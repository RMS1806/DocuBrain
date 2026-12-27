# DocuBrain mind map

GitHub and VS Code (with a Mermaid extension) draw the diagrams below.

## What is in the app

```mermaid
mindmap
  root((DocuBrain))
    Screens - frontend/src
      App.jsx - which side of the cover you are on
      Public.jsx - the cover, sign in, register
        Tour.jsx - the rest of the landing page
      Dashboard.jsx - index tabs, pages that turn
        useNotifications.js - live updates
      DocumentList.jsx - upload, shelf, delete
        Reader.jsx - the PDF as a book, or scrolling
        PdfPage.jsx and pdf.js - draw its pages
      ChatInterface.jsx - ask questions
      Quizzes.jsx - quizzes
        Deck.jsx - flashcards to swipe
      Analytics.jsx
      Progress.jsx
      AiOps.jsx - admins only
      Marbled paper
        marble/recipes.js - file name to pattern
        marble/engine.js - WebGL ink
        marble/bath.js - pour, comb, stir
        Marble.jsx and Notebook.jsx - use it in a page
      ui.jsx and lib.js - shared pieces
      api.js - session and every request
    API - backend/app/api/v1
      auth - register, login, refresh, logout
      documents - upload, list, read, delete
      chat - sessions and streamed answers
      quiz - generate, open, attempt
      analytics and progress - stats
      ws - live notifications
      ops - AI health and incidents, admins only
    Logic - backend/app/services
      document_service
      rag_service - passages in, answer out
      retrieval_service - Pinecone, keyword standby
      llm_router - main model, then backup
      telemetry - time, tokens, cost per AI call
      aiops_service - find incidents, reroute, explain
      chat_service
      quiz_service
      auth_service
      audit_service - who did what
    Background - backend/app/workers
      document_worker - PDF to text to vectors
      ops_tasks - AI health checks, old-document copy
    Safety - backend/app/core
      circuit_breaker - stop calling a dead service
      security - passwords and tokens
      rate_limiter - stop guessing and overuse
      middleware - headers, size limits, request ids
      tls - check who the database and Redis really are
      rbac - who may do what
      rate_limiter - production only
      middleware - errors, metrics, request ids
    Storage
      Postgres via PgBouncer - all records
      Redis - job queue, cache, sessions, push
      MinIO or S3 - the PDF files
      Pinecone - searchable passages
    Outside AI
      Gemini - embeddings, chat, quizzes
    Running it
      docker-compose.yml - this PC
      infra/nginx.conf - front door, port 80
      terraform - AWS server
      .github/workflows - automatic checks
      k6 and scripts - load tests
      backend/evals - search quality tests
```

## What happens when you upload a PDF

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant S as MinIO / S3
    participant W as Worker
    participant G as Gemini
    participant P as Pinecone
    B->>A: POST /upload/ (max 20 MB)
    A->>S: save the file
    A->>W: queue a job (Redis)
    A-->>B: status "pending"
    W->>S: download, extract text
    W->>G: turn passages into vectors
    W->>P: store vectors
    W-->>B: "ready" or "failed" + reason (WebSocket)
```

## What happens when you ask a question

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant G as Gemini
    participant P as Pinecone
    B->>A: POST /chat/sessions/{id}/stream
    A->>G: question to vector
    A->>P: 5 closest passages, this user only
    A->>G: passages + history + question
    G-->>B: answer, word by word
    A-->>B: source file names, then done
```

Chat events are JSON, one per `data:` line:
`{"type": "token" | "sources" | "error" | "done", "value": …}`

## Run it

```
docker compose up -d
```

App: http://localhost:5173 · API docs: http://localhost/docs · Files: http://localhost:9001

After changing `backend/requirements.txt` or `frontend/package.json`, add `--build`.
After changing backend Python code: `docker compose restart backend worker`.

## What happens when the AI misbehaves

```mermaid
flowchart LR
    Q[Question or quiz] --> S{Pinecone and<br/>embeddings OK?}
    S -- yes --> P[Semantic search]
    S -- "no, or over 8 s" --> K[Postgres keyword search]
    P --> M{Main model OK?}
    K --> M
    M -- yes --> A[Answer]
    M -- "no, or silent for 15 s" --> B[Backup model] --> A
    A --> T[(Trace: time, tokens,<br/>cost, outcome - no text)]
    T -- "at most once a minute" --> D[Detector in the worker]
    D -- problem --> I[Incident on the AI Ops screen]
    D -- "main model bad" --> R[Backup goes first for 10 min]
    I --> E[AI writes the likely cause]
    D -- "back to normal" --> C[Incident closed]
```

To see the AI Ops screen, put your account's email in `ADMIN_EMAILS` and restart the backend.
