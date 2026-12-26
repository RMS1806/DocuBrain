from typing import List

from pydantic import BaseModel

from app.schemas.common import UTCDateTime


class WeeklyScoreTrend(BaseModel):
    week_start: UTCDateTime
    avg_score_pct: float
    attempts: int


class MostStudiedDocument(BaseModel):
    document_id: int
    filename: str
    quiz_count: int


class AnalyticsDashboard(BaseModel):
    documents_uploaded: int
    quizzes_generated: int
    chat_messages_sent: int
    weekly_score_trend: List[WeeklyScoreTrend]
    most_studied_documents: List[MostStudiedDocument]
