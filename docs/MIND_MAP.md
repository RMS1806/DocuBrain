# DocuBrain mind map

GitHub and VS Code (with a Mermaid extension) draw the diagrams below.

## What is in the app

```mermaid
mindmap
  root((DocuBrain))
    Screens - frontend/src
      Login.jsx
      Dashboard.jsx
        useNotifications.js - live updates
      DocumentList.jsx - upload and delete
      ChatInterface.jsx - ask questions
      Quizzes.jsx - quizzes and flashcards
      Analytics.jsx
      Progress.jsx
      api.js - session and every request
    API - backend/app/api/v1
      auth - register, login, refresh, logout
      documents - upload, list, delete
      chat - sessions and streamed answers
      quiz - generate, open, attempt
      analytics and progress - stats
      ws - live notifications
    Logic - backend/app/services
      document_service
      rag_service - find passages, ask Gemini
      chat_service
      quiz_service
      auth_service
      audit_service - who did what
    Background - backend/app/workers
      document_worker - PDF to text to vectors
    Safety - backend/app/core
      circuit_breaker - stop calling a dead service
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
