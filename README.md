# MEMEX Worktable — prototype 0.1

A local-first, multi-source reading and cross-reference workspace. Bring up to four webpages or PDFs to one worktable, search exact terms across them, discover related passages, track learned sections, ask questions over retrieved excerpts, and save findings as Markdown for Obsidian.

> This is an early functional prototype, not a production research platform. Context Find uses a transparent local relevance fallback by default. If an OpenAI-compatible API key is configured, candidate passages are additionally judged and reranked by the configured model. Full embedding-based semantic retrieval, OCR, advanced mind maps, and autonomous web discovery are intentionally out of scope for v0.1.

## Features

- **Four-book worktable:** maximum four sources at a time.
- **URL ingestion:** extracts readable text from publicly accessible HTML pages.
- **PDF ingestion:** extracts text blocks, retains page numbers, and offers a reflowable EPUB export. Scanned PDFs need OCR; complex page layouts may differ after reflow.
- **Word Find:** exact phrase search across all loaded sources.
- **Context Find:** ranks passages by related vocabulary and concept hints; optional AI reranking distinguishes same-concept passages, alternate explanations, prerequisites and examples.
- **Reading desk:** reflow PDF text for comfortable reading, adjust type and page tone, and save passage highlights, underlines, and links.
- **Learning trail:** mark source sections as learned or return them to in-progress.
- **Investigate:** ask questions against retrieved passages. With AI configured, answers are grounded in supplied excerpts and asked to cite source/section/page.
- **Notebook:** save findings locally and export one Markdown file compatible with Obsidian.

## Requirements

- Python 3.10+
- Internet access for installing dependencies and fetching public webpage URLs
- Optional OpenAI-compatible API key for AI reranking and grounded answers

## Run locally

### Windows PowerShell

```powershell
cd memex-worktable
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
# Optional: edit .env and add OPENAI_API_KEY
uvicorn main:app --reload
```

### Linux / macOS

```bash
cd memex-worktable
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Optional: edit .env and add OPENAI_API_KEY
uvicorn main:app --reload
```

Open http://127.0.0.1:8000.

The first launch creates `data/memex.db`. Your sources and notes remain in that local database. The notebook export is available at http://127.0.0.1:8000/api/notebook/export.md.

## Optional AI configuration

Set these values in `.env` (or your shell environment):

```env
OPENAI_API_KEY=your_key_here
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini
```

The backend uses an OpenAI-compatible Chat Completions endpoint. Other compatible providers can be used by changing `OPENAI_BASE_URL` and `OPENAI_MODEL` according to that provider's API compatibility. A ChatGPT or Claude subscription does not automatically include API credits.

When AI is enabled:
- Context Find sends up to 16 candidate passages to the configured provider for relevance judgement after you submit a search.
- Investigate sends up to 12 retrieved passages to the configured provider to answer your question.

Do not import confidential, copyrighted, or sensitive material unless you have the right to process it. Review the configured provider's data-handling terms.

## Current limitations

- Four sources per worktable, not multiple saved worktables.
- URL extraction supports accessible HTML/text pages. It does not render JavaScript-heavy sites, bypass paywalls, or handle authentication.
- Redirecting URLs are rejected; paste the final URL.
- Scanned PDFs need OCR, which is not included.
- PDF sections are represented as pages; webpages use extracted headings when available.
- Local Context Find is a lightweight lexical/concept-hint ranking system, not a true embedding model. AI reranking improves judgement only when configured and should still be verified against the cited source.
- Learning state is section-level and manually controlled. Concept-level mastery and adaptive quizzes are future work.
- The notebook is a basic local Markdown note store/export, not a full Obsidian sync plugin.
- The prototype is intended for localhost use. Do not expose it directly to the public internet without authentication, hardened URL fetching/SSRF controls, upload scanning, rate limits, and security review.

## Suggested next milestones

1. Add embedding-based retrieval and per-source vector caching.
2. Add a side-by-side reader and persistent passage annotations.
3. Build concept-level learning states and AI-generated retrieval-practice quizzes.
4. Add a source-aware investigation trail that can discover and import new URLs with explicit user approval.
5. Build a contextual knowledge graph from passages, concepts and source citations.
6. Add OCR and better document parsers.
7. Add Obsidian vault sync through a user-selected local vault folder or a dedicated plugin.

## Project structure

```text
memex-worktable/
├── main.py                 # FastAPI backend and SQLite data layer
├── requirements.txt
├── .env.example
├── README.md
├── data/                   # Created database and notebook export
└── static/
    ├── index.html
    ├── styles.css
    ├── swiss.css
    └── app.js
```
