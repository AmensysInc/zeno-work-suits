from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.api import (
    auth,
    admin,
    projects,
    issues,
    criteria,
    sprints,
    test_cases,
    shared_steps,
    executions,
    quality,
    reports,
    comments,
    attachments,
    chat,
    calls,
    meetings,
    guests,
    notifications,
    transcripts,
    automations,
    ai_generator,
    voice,
    github,
)

app = FastAPI(title="Zeno TeamSuite API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)
for module in (
    auth,
    admin,
    projects,
    issues,
    criteria,
    sprints,
    test_cases,
    shared_steps,
    executions,
    quality,
    reports,
    comments,
    attachments,
    chat,
    calls,
    meetings,
    guests,
    notifications,
    transcripts,
    automations,
    ai_generator,
    voice,
    github,
):
    app.include_router(module.router, prefix="/api")


@app.get("/api/health")
def health():
    return {"status": "ok"}
