from __future__ import annotations

import ipaddress
import json
from html.parser import HTMLParser
import os
import re
import socket
import sqlite3
import uuid
from html import escape as html_escape
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import requests
try:
    import trafilatura
except ImportError:  # graceful fallback for minimal installs
    trafilatura = None
import fitz
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
DATA = ROOT / "data"
DATA.mkdir(exist_ok=True)
DB_PATH = DATA / "memex.db"
MAX_BOOKS = 4
MAX_UPLOAD = 30 * 1024 * 1024

app = FastAPI(title="MEMEX Worktable", version="0.1.0")
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


# ---------- database ----------
def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    with db() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS sources (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            url TEXT,
            kind TEXT NOT NULL,
            created_at TEXT NOT NULL,
            word_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS sections (
            id TEXT PRIMARY KEY,
            source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            learned INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS chunks (
            id TEXT PRIMARY KEY,
            source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
            section_id TEXT REFERENCES sections(id) ON DELETE SET NULL,
            section_title TEXT,
            text TEXT NOT NULL,
            page_no INTEGER,
            sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS annotations (
            id TEXT PRIMARY KEY,
            source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
            section_id TEXT REFERENCES sections(id) ON DELETE SET NULL,
            chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('highlight', 'underline', 'link')),
            start_offset INTEGER NOT NULL,
            end_offset INTEGER NOT NULL,
            quote TEXT NOT NULL,
            href TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS reading_activity (
            activity_date TEXT PRIMARY KEY,
            minutes INTEGER NOT NULL DEFAULT 0,
            pages INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS reading_visits (
            source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
            section_id TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
            activity_date TEXT NOT NULL,
            PRIMARY KEY (source_id, section_id, activity_date)
        );
        CREATE TABLE IF NOT EXISTS achievements (
            achievement_key TEXT PRIMARY KEY,
            unlocked_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS notebook (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS wall_notes (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            body TEXT NOT NULL DEFAULT '',
            quote TEXT,
            source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
            section_id TEXT REFERENCES sections(id) ON DELETE SET NULL,
            chunk_id TEXT,
            x INTEGER NOT NULL DEFAULT 48,
            y INTEGER NOT NULL DEFAULT 48,
            color TEXT NOT NULL DEFAULT 'yellow',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS wall_links (
            source_note_id TEXT NOT NULL REFERENCES wall_notes(id) ON DELETE CASCADE,
            target_note_id TEXT NOT NULL REFERENCES wall_notes(id) ON DELETE CASCADE,
            PRIMARY KEY (source_note_id, target_note_id),
            CHECK (source_note_id != target_note_id)
        );
        CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source_id);
        CREATE INDEX IF NOT EXISTS idx_sections_source ON sections(source_id);
        CREATE INDEX IF NOT EXISTS idx_wall_notes_source ON wall_notes(source_id);
        """)


init_db()


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize_pdf_text(text: str, page_no: Optional[int] = None, first_chunk: bool = True) -> str:
    blocks = [part.strip() for part in re.split(r"\n\s*\n+", text) if part.strip()]
    if len(blocks) == 1:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        if page_no == 1 and first_chunk and len(lines) > 8:
            blocks = [" ".join(lines[:2]), " ".join(lines[2:5]), " ".join(lines[5:])]
        else:
            blocks = [" ".join(lines)] if lines else []
    return "\n\n".join(re.sub(r"\s*\n\s*", " ", block).strip() for block in blocks)


def chunk_overlap(previous: str, current: str, limit: int = 160) -> int:
    maximum = min(limit, len(previous), len(current))
    for size in range(maximum, 39, -1):
        if previous.endswith(current[:size]):
            return size
    return 0


def create_epub(path: Path, title: str, pages: list[tuple[int, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    chapters: list[tuple[str, str, str]] = []
    for page_no, page_text in pages:
        paragraphs = [part.strip() for part in re.split(r"\n\s*\n+", page_text) if part.strip()]
        if not paragraphs and page_text.strip():
            paragraphs = [page_text.strip()]
        paragraph_html = []
        for text in paragraphs:
            normalized = re.sub(r"\s*\n\s*", " ", text)
            paragraph_html.append(f"<p>{html_escape(normalized)}</p>")
        body = "".join(paragraph_html)
        filename = f"chapter-{page_no:04d}.xhtml"
        chapters.append((filename, f"Page {page_no}", body))

    if not chapters:
        chapters.append(("chapter-0001.xhtml", "Reading", "<p>No readable text was extracted.</p>"))

    nav_items = "".join(
        f'<li><a href="{filename}">{html_escape(label)}</a></li>'
        for filename, label, _ in chapters
    )
    manifest_items = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
    spine_items = []
    for index, (filename, _, _) in enumerate(chapters, start=1):
        manifest_items += f'<item id="chapter-{index}" href="{filename}" media-type="application/xhtml+xml"/>'
        spine_items.append(f'<itemref idref="chapter-{index}"/>')
    package = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" '
        'unique-identifier="book-id" xml:lang="en">'
        f'<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f'<dc:identifier id="book-id">urn:uuid:{html_escape(str(uuid.uuid4()))}</dc:identifier>'
        f'<dc:title>{html_escape(title)}</dc:title><dc:language>en</dc:language>'
        '</metadata>'
        f'<manifest>{manifest_items}</manifest><spine>{"".join(spine_items)}</spine></package>'
    )
    nav = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">'
        f'<head><title>{html_escape(title)}</title></head><body><nav epub:type="toc" id="toc">'
        f'<h1>Contents</h1><ol>{nav_items}</ol></nav></body></html>'
    )
    container = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>'
        '</rootfiles></container>'
    )
    with ZipFile(path, "w") as archive:
        archive.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        archive.writestr("META-INF/container.xml", container, compress_type=ZIP_DEFLATED)
        archive.writestr("EPUB/package.opf", package, compress_type=ZIP_DEFLATED)
        archive.writestr("EPUB/nav.xhtml", nav, compress_type=ZIP_DEFLATED)
        for filename, label, body in chapters:
            style = (
                "body{max-width:42rem;margin:8vh auto;padding:0 1.5rem;color:#24283a;"
                "font:1.05rem/1.8 Georgia,serif}h1{font:600 1.8rem/1.2 sans-serif;"
                "border-bottom:1px solid #ccd0dc;padding-bottom:.6rem}p{margin:0 0 1.2em}"
            )
            chapter = (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<html xmlns="http://www.w3.org/1999/xhtml" lang="en">'
                f'<head><title>{html_escape(label)}</title><style>{style}</style></head>'
                f'<body><h1>{html_escape(label)}</h1>{body}</body></html>'
            )
            archive.writestr(f"EPUB/{filename}", chapter, compress_type=ZIP_DEFLATED)


def words(text: str) -> int:
    return len(re.findall(r"\b[\w'-]+\b", text))


def split_chunks(text: str, size: int = 1100, overlap: int = 160) -> list[str]:
    text = re.sub(r"\r", "", text)
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    chunks: list[str] = []
    current = ""
    for para in paragraphs:
        if len(para) > size:
            if current:
                chunks.append(current.strip())
                current = ""
            start = 0
            while start < len(para):
                chunks.append(para[start:start + size].strip())
                start += size - overlap
            continue
        if len(current) + len(para) + 2 > size and current:
            chunks.append(current.strip())
            tail = current[-overlap:] if overlap else ""
            current = (tail + "\n\n" + para).strip()
        else:
            current = (current + "\n\n" + para).strip()
    if current:
        chunks.append(current.strip())
    return [c for c in chunks if len(c) > 35]


def sectionize(text: str, kind: str) -> list[tuple[str, str, Optional[int]]]:
    """Return (section title, section body, page number). Keeps extraction intentionally conservative."""
    if kind == "pdf":
        # PDF extraction is performed page-by-page and pages become useful, navigable sections.
        return []
    lines = text.splitlines()
    sections: list[tuple[str, list[str], Optional[int]]] = []
    title = "Introduction"
    body: list[str] = []
    for line in lines:
        stripped = line.strip()
        heading = bool(re.match(r"^(#{1,4}\s+|\d+(?:\.\d+)*[.)]?\s+[A-Z])", stripped))
        if heading and len(stripped) < 150:
            if body:
                sections.append((title, body, None))
            title = re.sub(r"^#{1,4}\s+", "", stripped)
            body = []
        else:
            body.append(line)
    if body:
        sections.append((title, body, None))
    if not sections:
        sections = [("Full text", lines, None)]
    return [(t, "\n".join(b).strip(), p) for t, b, p in sections if "\n".join(b).strip()]


def add_source(title: str, source_url: Optional[str], kind: str, content: str,
               page_texts: Optional[list[tuple[int, str]]] = None) -> dict:
    with db() as con:
        count = con.execute("SELECT COUNT(*) FROM sources").fetchone()[0]
        if count >= MAX_BOOKS:
            raise HTTPException(409, "Your worktable already has four books. Remove one before adding another.")
        source_id = str(uuid.uuid4())
        con.execute("INSERT INTO sources(id,title,url,kind,created_at,word_count) VALUES(?,?,?,?,?,?)",
                    (source_id, title[:180], source_url, kind, now(), words(content)))
        section_rows: list[tuple[str, str, str, Optional[int]]] = []
        if page_texts is not None:
            for page, page_content in page_texts:
                if page_content.strip():
                    section_rows.append((str(uuid.uuid4()), f"Page {page}", page_content, page))
        else:
            for section_title, section_body, page in sectionize(content, kind):
                section_rows.append((str(uuid.uuid4()), section_title[:180], section_body, page))
        if not section_rows:
            section_rows = [(str(uuid.uuid4()), "Full text", content, None)]
        for order, (section_id, section_title, section_body, page) in enumerate(section_rows):
            con.execute("INSERT INTO sections(id,source_id,title,learned,sort_order) VALUES(?,?,?,?,?)",
                        (section_id, source_id, section_title, 0, order))
            for chunk_order, chunk in enumerate(split_chunks(section_body)):
                con.execute("INSERT INTO chunks(id,source_id,section_id,section_title,text,page_no,sort_order) VALUES(?,?,?,?,?,?,?)",
                            (str(uuid.uuid4()), source_id, section_id, section_title, chunk, page, chunk_order))
        return {"id": source_id, "title": title[:180], "kind": kind, "url": source_url,
                "word_count": words(content), "section_count": len(section_rows)}


class BasicHTMLExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts: list[str] = []
        self.title_parts: list[str] = []
        self.in_title = False
        self.skip_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag == "title": self.in_title = True
        if tag in {"script", "style", "noscript", "svg", "nav", "footer", "header"}: self.skip_depth += 1
        if tag in {"p", "div", "article", "section", "h1", "h2", "h3", "li", "br"} and self.skip_depth == 0:
            self.parts.append("\n\n")

    def handle_endtag(self, tag):
        if tag == "title": self.in_title = False
        if tag in {"script", "style", "noscript", "svg", "nav", "footer", "header"} and self.skip_depth:
            self.skip_depth -= 1
        if tag in {"p", "div", "article", "section", "h1", "h2", "h3", "li"} and self.skip_depth == 0:
            self.parts.append("\n\n")

    def handle_data(self, data):
        if self.in_title: self.title_parts.append(data)
        elif self.skip_depth == 0 and data.strip(): self.parts.append(data.strip())


def extract_html(html: str) -> tuple[str, str]:
    if trafilatura is not None:
        extracted = trafilatura.extract(html, include_comments=False, include_tables=True,
                                        output_format="markdown", favor_recall=True)
        metadata = trafilatura.extract_metadata(html)
        title = metadata.title if metadata and metadata.title else "Web article"
        if extracted and len(extracted.strip()) >= 100:
            return title, extracted
    parser = BasicHTMLExtractor()
    parser.feed(html)
    title = " ".join(" ".join(parser.title_parts).split()) or "Web article"
    extracted = re.sub(r"[ \t]+", " ", "".join(parser.parts))
    extracted = re.sub(r"\n{3,}", "\n\n", extracted).strip()
    return title, extracted


def validate_public_url(url: str) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(400, "Please provide a complete http:// or https:// URL.")
    host = parsed.hostname.lower()
    if host in {"localhost", "localhost.localdomain"}:
        raise HTTPException(400, "Local URLs are not supported.")
    try:
        addresses = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
        for item in addresses:
            ip = ipaddress.ip_address(item[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                raise HTTPException(400, "Private or local network URLs are not supported.")
    except socket.gaierror:
        raise HTTPException(400, "The URL hostname could not be resolved.")
    return url.strip()


def source_list() -> list[dict]:
    with db() as con:
        rows = con.execute("""
        SELECT s.*, (SELECT COUNT(*) FROM sections x WHERE x.source_id=s.id) section_count,
        (SELECT COUNT(*) FROM sections x WHERE x.source_id=s.id AND x.learned=1) learned_count
        FROM sources s ORDER BY s.created_at
        """).fetchall()
        return [dict(r) for r in rows]


# ---------- API models ----------
class UrlIn(BaseModel):
    url: str


class SearchIn(BaseModel):
    query: str
    mode: str = "context"
    source_id: Optional[str] = None


class AskIn(BaseModel):
    question: str
    source_ids: Optional[list[str]] = None


class SectionState(BaseModel):
    learned: bool


class NotebookIn(BaseModel):
    title: str
    body: str


class WallNoteIn(BaseModel):
    title: str = "Untitled note"
    body: str = ""
    quote: Optional[str] = None
    source_id: Optional[str] = None
    section_id: Optional[str] = None
    chunk_id: Optional[str] = None
    x: int = 48
    y: int = 48
    color: str = "yellow"


class WallNotePatch(BaseModel):
    title: Optional[str] = None
    body: Optional[str] = None
    x: Optional[int] = None
    y: Optional[int] = None
    color: Optional[str] = None


class WallLinkIn(BaseModel):
    source_note_id: str
    target_note_id: str


class AnnotationIn(BaseModel):
    source_id: str
    chunk_id: str
    section_id: Optional[str] = None
    kind: str
    start_offset: int
    end_offset: int
    quote: str
    href: Optional[str] = None


class ReadingVisitIn(BaseModel):
    source_id: str
    section_id: str


class ReadingMinutesIn(BaseModel):
    source_id: str
    minutes: int = 1


# ---------- retrieval / AI ----------
STOP = set("the a an and or but of to in on for with by from as is are was were be been being that this these those it its into about than then when where what which who how why can could should would may might will shall not no yes if at we you they them their our your i he she his her do does did have has had".split())
SYNONYMS = {
    "cpu scheduling": ["processor allocation", "process scheduling", "scheduler", "time sharing", "execution queue"],
    "memory management": ["virtual memory", "paging", "segmentation", "address translation", "memory allocation"],
    "machine learning": ["statistical learning", "model training", "neural network", "supervised learning", "inference"],
    "deadlock": ["circular wait", "resource allocation", "mutual exclusion", "hold and wait"],
    "graph traversal": ["breadth first search", "depth first search", "vertex exploration", "node traversal"],
}


def tokens(s: str) -> set[str]:
    return {t.lower() for t in re.findall(r"[a-zA-Z][a-zA-Z0-9_-]{1,}", s) if t.lower() not in STOP}


def llm_chat(messages: list[dict], temperature: float = 0.2) -> Optional[str]:
    key = os.getenv("OPENAI_API_KEY")
    if not key:
        return None
    base = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    try:
        response = requests.post(base + "/chat/completions", headers={
            "Authorization": f"Bearer {key}", "Content-Type": "application/json"
        }, json={"model": model, "messages": messages, "temperature": temperature}, timeout=45)
        response.raise_for_status()
        return response.json()["choices"][0]["message"]["content"]
    except Exception as exc:
        return f"AI provider error: {exc}"


def find_passages(query: str, mode: str, source_id: Optional[str] = None) -> list[dict]:
    if not query.strip():
        return []
    with db() as con:
        sql = """SELECT c.*, s.title source_title, s.kind source_kind, s.url source_url
                 FROM chunks c JOIN sources s ON s.id=c.source_id"""
        params: list = []
        if source_id:
            sql += " WHERE c.source_id=?"
            params.append(source_id)
        rows = [dict(r) for r in con.execute(sql, params).fetchall()]
    q = re.sub(r"\s+", " ", query.strip().lower())
    q_tokens = tokens(query)
    expansions: set[str] = set()
    for term, related in SYNONYMS.items():
        if term in q or any(t in q for t in term.split()):
            expansions.update(tokens(" ".join(related)))
    ranked = []
    for row in rows:
        body = row["text"]
        lower = body.lower()
        normalized_lower = re.sub(r"\s+", " ", lower)
        if mode == "word":
            if q not in normalized_lower:
                continue
            score = 1.0 + min(normalized_lower.count(q), 5) * 0.1
            reason = "Exact text match"
        else:
            body_tokens = tokens(body)
            overlap = len(q_tokens & body_tokens)
            expanded_overlap = len(expansions & body_tokens)
            exact_phrase = 1 if q in normalized_lower else 0
            # Transparent lexical fallback; the UI labels this as a relevance estimate, not AI understanding.
            score = (overlap / max(len(q_tokens), 1)) * 0.65 + min(expanded_overlap, 5) * 0.045 + exact_phrase * 0.25
            if score < 0.12:
                continue
            reason = "Concept and terminology overlap" if expanded_overlap else "Related vocabulary"
        row["score"] = round(min(score, 1.0), 3)
        row["reason"] = reason
        ranked.append(row)
    ranked.sort(key=lambda x: x["score"], reverse=True)
    return ranked[:40]


# ---------- routes ----------
@app.get("/")
def home():
    return FileResponse(ROOT / "static" / "index.html")


@app.get("/api/health")
def health():
    return {"ok": True, "ai_configured": bool(os.getenv("OPENAI_API_KEY")), "max_books": MAX_BOOKS}


@app.get("/api/sources")
def get_sources():
    return {"sources": source_list(), "limit": MAX_BOOKS}


@app.post("/api/sources/url")
def add_url(payload: UrlIn):
    url = validate_public_url(payload.url)
    try:
        with requests.get(url, headers={"User-Agent": "MEMEX-Worktable/0.1 (personal research prototype)"},
                          timeout=20, allow_redirects=False, stream=True) as response:
            if 300 <= response.status_code < 400:
                raise HTTPException(400, "This URL redirects. Try the final destination URL directly.")
            response.raise_for_status()
            content_type = response.headers.get("content-type", "")
            if "text/html" not in content_type and "text/plain" not in content_type:
                raise HTTPException(415, "This URL does not appear to serve an HTML or text page. Upload a PDF instead.")
            if int(response.headers.get("content-length", "0") or 0) > 8 * 1024 * 1024:
                raise HTTPException(413, "This webpage is larger than the 8 MB prototype limit.")
            raw_html = response.raw.read(8 * 1024 * 1024 + 1)
            if len(raw_html) > 8 * 1024 * 1024:
                raise HTTPException(413, "This webpage is larger than the 8 MB prototype limit.")
            html = raw_html.decode(response.encoding or "utf-8", errors="replace")
        title, extracted = extract_html(html)
        if not extracted or len(extracted.strip()) < 100:
            raise HTTPException(422, "Couldn't extract enough readable text from this page. It may be paywalled or script-rendered.")
        if title == "Web article": title = urlparse(url).netloc
        return {"source": add_source(title, url, "url", extracted)}
    except HTTPException:
        raise
    except requests.RequestException as exc:
        raise HTTPException(400, f"Could not fetch URL: {exc}")


@app.post("/api/sources/pdf")
async def add_pdf(file: UploadFile = File(...)):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(415, "Please upload a PDF file.")
    raw = await file.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(413, "PDF exceeds the 30 MB prototype limit.")
    try:
        doc = fitz.open(stream=raw, filetype="pdf")
        page_texts = []
        for index, page in enumerate(doc):
            blocks = []
            for block in page.get_text("blocks", sort=True):
                if len(block) > 6 and block[6] != 0:
                    continue
                block_text = str(block[4]).strip()
                block_text = re.sub(r"-\s*\n\s*", "", block_text)
                block_text = re.sub(r"\s*\n\s*", " ", block_text)
                block_text = re.sub(r"[ \t]+", " ", block_text).strip()
                if block_text:
                    blocks.append(block_text)
            page_text = "\n\n".join(blocks) or page.get_text("text")
            page_texts.append((index + 1, page_text))
        text = "\n\n".join(f"[Page {p}]\n{t}" for p, t in page_texts if t.strip())
        if len(text.strip()) < 80:
            raise HTTPException(422, "This PDF has little extractable text. Scanned PDFs need OCR, which isn't included yet.")
        title = (doc.metadata or {}).get("title", "").strip() or Path(file.filename).stem
        source = add_source(title, None, "pdf", text, page_texts)
        create_epub(DATA / f"{source['id']}.epub", source["title"], page_texts)
        return {"source": source}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, f"Could not read PDF: {exc}")


@app.delete("/api/sources/{source_id}")
def delete_source(source_id: str):
    with db() as con:
        cur = con.execute("DELETE FROM sources WHERE id=?", (source_id,))
        if cur.rowcount == 0:
            raise HTTPException(404, "Book not found.")
    (DATA / f"{source_id}.epub").unlink(missing_ok=True)
    return {"ok": True}


@app.get("/api/sources/{source_id}/sections")
def get_sections(source_id: str):
    with db() as con:
        rows = con.execute("SELECT * FROM sections WHERE source_id=? ORDER BY sort_order", (source_id,)).fetchall()
        if not rows:
            exists = con.execute("SELECT 1 FROM sources WHERE id=?", (source_id,)).fetchone()
            if not exists:
                raise HTTPException(404, "Book not found.")
        return {"sections": [dict(r) for r in rows]}


@app.patch("/api/sections/{section_id}")
def set_section(section_id: str, payload: SectionState):
    with db() as con:
        cur = con.execute("UPDATE sections SET learned=? WHERE id=?", (1 if payload.learned else 0, section_id))
        if cur.rowcount == 0:
            raise HTTPException(404, "Section not found.")
    return {"ok": True, "learned": payload.learned}


@app.get("/api/sources/{source_id}/reader")
def read_source(source_id: str):
    with db() as con:
        source = con.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
        if not source:
            raise HTTPException(404, "Book not found.")
        chunks = con.execute("SELECT id,section_id,section_title,text,page_no,sort_order FROM chunks WHERE source_id=? ORDER BY rowid LIMIT 120", (source_id,)).fetchall()
        annotations = con.execute(
            "SELECT id,chunk_id,kind,start_offset,end_offset,quote,href,created_at FROM annotations WHERE source_id=? ORDER BY start_offset",
            (source_id,),
        ).fetchall()
        normalized_chunks = [dict(chunk) for chunk in chunks]
        if source["kind"] == "pdf":
            previous_by_section: dict[str, str] = {}
            for chunk in normalized_chunks:
                normalized = normalize_pdf_text(
                    chunk["text"], chunk["page_no"], chunk["sort_order"] == 0
                )
                previous = previous_by_section.get(chunk["section_id"] or "")
                overlap = chunk_overlap(previous, normalized) if previous else 0
                chunk["display_start"] = overlap
                chunk["text"] = normalized[overlap:]
                previous_by_section[chunk["section_id"] or ""] = normalized
        else:
            for chunk in normalized_chunks:
                chunk["display_start"] = 0
        return {"source": dict(source), "chunks": normalized_chunks,
                "annotations": [dict(annotation) for annotation in annotations]}


@app.get("/api/sources/{source_id}/epub")
def download_epub(source_id: str):
    path = DATA / f"{source_id}.epub"
    with db() as con:
        source = con.execute("SELECT id,title,kind FROM sources WHERE id=?", (source_id,)).fetchone()
        if not source:
            raise HTTPException(404, "Book not found.")
        if source["kind"] != "pdf":
            raise HTTPException(415, "EPUB export is available for PDF sources.")
        if not path.exists():
            rows = con.execute(
                "SELECT page_no,text FROM chunks WHERE source_id=? ORDER BY rowid", (source_id,)
            ).fetchall()
            pages: dict[int, list[str]] = {}
            for row in rows:
                page_no = row["page_no"] or len(pages) + 1
                pages.setdefault(page_no, []).append(row["text"])
            page_texts = []
            for page_no, chunks in pages.items():
                merged = chunks[0] if chunks else ""
                for chunk_text in chunks[1:]:
                    overlap = chunk_overlap(merged, chunk_text)
                    merged += chunk_text[overlap:]
                page_texts.append((page_no, normalize_pdf_text(merged, page_no)))
            create_epub(path, source["title"], page_texts)
        filename = f"{source['title']}.epub"
    return FileResponse(path, filename=filename, media_type="application/epub+zip")


@app.post("/api/annotations")
def create_annotation(payload: AnnotationIn):
    if payload.kind not in {"highlight", "underline", "link"}:
        raise HTTPException(400, "Choose highlight, underline, or link.")
    if payload.start_offset < 0 or payload.end_offset <= payload.start_offset:
        raise HTTPException(400, "The selected passage range is invalid.")
    if not payload.quote or len(payload.quote) > 10000:
        raise HTTPException(400, "Select a passage shorter than 10,000 characters.")
    if payload.kind == "link":
        parsed = urlparse(payload.href or "")
        if parsed.scheme not in {"http", "https", "mailto"}:
            raise HTTPException(400, "Links must use http, https, or mailto.")
    elif payload.href:
        raise HTTPException(400, "Only link annotations can include a URL.")

    with db() as con:
        chunk = con.execute(
            "SELECT c.source_id,c.section_id,c.text,c.page_no,c.sort_order,s.kind "
            "FROM chunks c JOIN sources s ON s.id=c.source_id WHERE c.id=?",
            (payload.chunk_id,),
        ).fetchone()
        if not chunk or chunk["source_id"] != payload.source_id:
            raise HTTPException(404, "The selected passage is no longer available.")
        text = normalize_pdf_text(chunk["text"], chunk["page_no"], chunk["sort_order"] == 0) if chunk["kind"] == "pdf" else chunk["text"]
        if payload.end_offset > len(text) or text[payload.start_offset:payload.end_offset] != payload.quote:
            raise HTTPException(409, "The passage changed. Select it again to annotate.")
        annotation_id = str(uuid.uuid4())
        created_at = now()
        section_id = payload.section_id if payload.section_id == chunk["section_id"] else chunk["section_id"]
        con.execute(
            "INSERT INTO annotations(id,source_id,section_id,chunk_id,kind,start_offset,end_offset,quote,href,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (annotation_id, payload.source_id, section_id, payload.chunk_id, payload.kind,
             payload.start_offset, payload.end_offset, payload.quote, payload.href, created_at),
        )
    return {"annotation": {"id": annotation_id, "chunk_id": payload.chunk_id, "kind": payload.kind,
            "start_offset": payload.start_offset, "end_offset": payload.end_offset,
            "quote": payload.quote, "href": payload.href, "created_at": created_at}}


@app.delete("/api/annotations/{annotation_id}")
def delete_annotation(annotation_id: str):
    with db() as con:
        cursor = con.execute("DELETE FROM annotations WHERE id=?", (annotation_id,))
        if cursor.rowcount == 0:
            raise HTTPException(404, "Annotation not found.")
    return {"ok": True}


@app.post("/api/search")
def search(payload: SearchIn):
    mode = "word" if payload.mode == "word" else "context"
    results = find_passages(payload.query, mode, payload.source_id)
    engine = "exact text" if mode == "word" else "local relevance fallback"
    # Optional AI reranking: the user explicitly initiated Context Find, so only a small
    # set of candidate excerpts is sent to the configured provider for relevance judgement.
    if mode == "context" and os.getenv("OPENAI_API_KEY"):
        # Ask the model for alternative terminology first, so candidate retrieval is not
        # restricted to the literal words in the selected passage.
        expansion_text = llm_chat([
            {"role": "system", "content": "Generate up to 8 concise search phrases for finding explanations of the same concept in textbooks. Include synonyms, alternate terminology, definitions, mechanisms and closely related technical terms. Return ONLY a JSON array of strings. Do not return broad unrelated topics."},
            {"role": "user", "content": payload.query}
        ])
        if expansion_text and not expansion_text.startswith("AI provider error:"):
            try:
                cleaned_terms = re.sub(r"^```(?:json)?\s*|\s*```$", "", expansion_text.strip(), flags=re.I)
                extra_terms = json.loads(cleaned_terms)
                merged = {r["id"]: r for r in results}
                if isinstance(extra_terms, list):
                    for term in extra_terms[:8]:
                        if isinstance(term, str) and term.strip():
                            for candidate in find_passages(term.strip(), "context", payload.source_id):
                                old_row = merged.get(candidate["id"])
                                if old_row is None or candidate["score"] > old_row["score"]:
                                    merged[candidate["id"]] = candidate
                results = sorted(merged.values(), key=lambda x: x["score"], reverse=True)[:30]
            except Exception:
                pass
        candidates = [{"id": r["id"], "book": r["source_title"], "section": r["section_title"],
                       "text": r["text"][:950]} for r in results[:16]]
        ranked_text = llm_chat([
            {"role": "system", "content": "You are a careful cross-book research indexer. Given a selected term and candidate excerpts, identify passages that explain the same concept, provide an alternative explanation, describe a prerequisite, give an example, or are merely loosely related. Do not equate keyword overlap with conceptual relevance. Return ONLY valid JSON: an array of objects with keys id, relevance (0-1), relation (same_concept|alternative_explanation|prerequisite|example|related|not_relevant), and reason (max 18 words). Include only relevant candidates."},
            {"role": "user", "content": json.dumps({"selected_concept": payload.query, "candidates": candidates}, ensure_ascii=False)}
        ])
        if ranked_text and not ranked_text.startswith("AI provider error:"):
            try:
                cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", ranked_text.strip(), flags=re.I)
                judged = json.loads(cleaned)
                by_id = {r["id"]: r for r in results}
                reranked = []
                for item in judged:
                    row = by_id.get(item.get("id"))
                    if row and float(item.get("relevance", 0)) >= 0.25:
                        row["score"] = round(float(item.get("relevance", 0)), 3)
                        row["reason"] = str(item.get("reason", "AI assessed relevance"))[:180]
                        row["relation"] = str(item.get("relation", "related"))
                        reranked.append(row)
                results = sorted(reranked, key=lambda x: x["score"], reverse=True)[:20]
                engine = "AI semantic judgement + local candidate retrieval"
            except Exception:
                engine = "local relevance fallback (AI response could not be parsed)"
    return {"results": results, "mode": mode, "engine": engine,
            "ai_configured": bool(os.getenv("OPENAI_API_KEY"))}


@app.post("/api/ask")
def ask(payload: AskIn):
    if not payload.question.strip():
        raise HTTPException(400, "Enter a question first.")
    passages = find_passages(payload.question, "context")
    if payload.source_ids:
        allowed = set(payload.source_ids)
        passages = [p for p in passages if p["source_id"] in allowed]
    passages = passages[:12]
    if not passages:
        return {"answer": "I couldn't find relevant passages in the current worktable. Try a different question or add another book.", "citations": []}
    context = "\n\n".join([f"[Source: {p['source_title']} | {p['section_title']} | page {p['page_no'] or 'n/a'}]\n{p['text']}" for p in passages])
    answer = llm_chat([
        {"role": "system", "content": "You are MEMEX, a careful research assistant. Answer only from the supplied source excerpts. Distinguish direct evidence from inference. Cite claims inline using [Book title, section, page]. If sources do not establish an answer, say so. Never invent quotations or page numbers."},
        {"role": "user", "content": f"Question: {payload.question}\n\nSource excerpts:\n{context}"}
    ])
    if answer is None:
        citations = [{"source": p["source_title"], "section": p["section_title"], "page": p["page_no"], "excerpt": p["text"][:420]} for p in passages[:5]]
        answer = "AI isn't configured yet. Here are the closest passages from your worktable. Add an OpenAI-compatible API key in .env to enable grounded answers.\n\n" + "\n\n".join([f"**{c['source']} — {c['section']}**\n{c['excerpt']}…" for c in citations])
    else:
        citations = [{"source": p["source_title"], "section": p["section_title"], "page": p["page_no"]} for p in passages[:8]]
    return {"answer": answer, "citations": citations}


@app.post("/api/notebook")
def save_notebook(payload: NotebookIn):
    note_id = str(uuid.uuid4())
    with db() as con:
        con.execute("INSERT INTO notebook(id,title,body,created_at) VALUES(?,?,?,?)",
                    (note_id, payload.title[:180], payload.body, now()))
    return {"id": note_id, "title": payload.title}


@app.get("/api/notebook")
def list_notebook():
    with db() as con:
        rows = con.execute("SELECT * FROM notebook ORDER BY created_at DESC").fetchall()
        return {"notes": [dict(r) for r in rows]}


@app.get("/api/notebook/export.md")
def export_notebook():
    with db() as con:
        rows = con.execute("SELECT * FROM notebook ORDER BY created_at DESC").fetchall()
    content = "# MEMEX Notebook\n\n" + "\n\n---\n\n".join([f"## {r['title']}\n\n{r['body']}" for r in rows])
    path = DATA / "MEMEX-Notebook.md"
    path.write_text(content, encoding="utf-8")
    return FileResponse(path, filename="MEMEX-Notebook.md", media_type="text/markdown")


@app.get("/api/wall")
def get_wall():
    with db() as con:
        notes = con.execute("""
            SELECT n.*, s.title source_title
            FROM wall_notes n LEFT JOIN sources s ON s.id=n.source_id
            ORDER BY n.created_at
        """).fetchall()
        links = con.execute("SELECT source_note_id, target_note_id FROM wall_links").fetchall()
    return {"notes": [dict(note) for note in notes], "links": [dict(link) for link in links]}


@app.post("/api/wall")
def create_wall_note(payload: WallNoteIn):
    if payload.color not in {"yellow", "pink", "blue", "green", "paper"}:
        raise HTTPException(400, "Choose a supported sticky note color.")
    note_id = str(uuid.uuid4())
    timestamp = now()
    with db() as con:
        con.execute("""
            INSERT INTO wall_notes
            (id, title, body, quote, source_id, section_id, chunk_id, x, y, color, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (note_id, payload.title[:180] or "Untitled note", payload.body[:20000], payload.quote,
              payload.source_id, payload.section_id, payload.chunk_id, max(16, payload.x), max(16, payload.y),
              payload.color, timestamp, timestamp))
    return {"id": note_id}


@app.patch("/api/wall/{note_id}")
def update_wall_note(note_id: str, payload: WallNotePatch):
    changes = {key: value for key, value in payload.dict(exclude_unset=True).items() if value is not None}
    if not changes:
        return {"ok": True}
    if "color" in changes and changes["color"] not in {"yellow", "pink", "blue", "green", "paper"}:
        raise HTTPException(400, "Choose a supported sticky note color.")
    if "title" in changes:
        changes["title"] = changes["title"][:180] or "Untitled note"
    if "body" in changes:
        changes["body"] = changes["body"][:20000]
    for key in ("x", "y"):
        if key in changes:
            changes[key] = max(16, changes[key])
    assignments = ", ".join(f"{key}=?" for key in changes)
    with db() as con:
        cursor = con.execute(f"UPDATE wall_notes SET {assignments}, updated_at=? WHERE id=?",
                             (*changes.values(), now(), note_id))
        if cursor.rowcount == 0:
            raise HTTPException(404, "Sticky note not found.")
    return {"ok": True}


@app.delete("/api/wall/{note_id}")
def delete_wall_note(note_id: str):
    with db() as con:
        cursor = con.execute("DELETE FROM wall_notes WHERE id=?", (note_id,))
        if cursor.rowcount == 0:
            raise HTTPException(404, "Sticky note not found.")
    return {"ok": True}


@app.post("/api/wall/links")
def create_wall_link(payload: WallLinkIn):
    if payload.source_note_id == payload.target_note_id:
        raise HTTPException(400, "A sticky note cannot link to itself.")
    note_ids = sorted((payload.source_note_id, payload.target_note_id))
    with db() as con:
        count = con.execute("SELECT COUNT(*) FROM wall_notes WHERE id IN (?, ?)", note_ids).fetchone()[0]
        if count != 2:
            raise HTTPException(404, "Both sticky notes must exist to link them.")
        con.execute("INSERT OR IGNORE INTO wall_links(source_note_id, target_note_id) VALUES (?, ?)", note_ids)
    return {"ok": True}


@app.delete("/api/wall/links/{source_note_id}/{target_note_id}")
def delete_wall_link(source_note_id: str, target_note_id: str):
    note_ids = sorted((source_note_id, target_note_id))
    with db() as con:
        con.execute("DELETE FROM wall_links WHERE source_note_id=? AND target_note_id=?", note_ids)
    return {"ok": True}


@app.get("/api/overview")
def overview():
    with db() as con:
        source_count = con.execute("SELECT COUNT(*) FROM sources").fetchone()[0]
        words_total = con.execute("SELECT COALESCE(SUM(word_count),0) FROM sources").fetchone()[0]
        learned = con.execute("SELECT COUNT(*) FROM sections WHERE learned=1").fetchone()[0]
        sections = con.execute("SELECT COUNT(*) FROM sections").fetchone()[0]
        notes = con.execute("SELECT COUNT(*) FROM notebook").fetchone()[0]
    return {"books": source_count, "words": words_total, "learned": learned, "sections": sections, "notes": notes}
