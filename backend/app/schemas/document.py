from pydantic import BaseModel, ConfigDict

from app.schemas.common import UTCDateTime


class DocumentResponse(BaseModel):
    id: int
    filename: str
    content_type: str | None = None
    file_size: int | None = None
    upload_date: UTCDateTime
    status: str
    summary: str | None = None

    model_config = ConfigDict(from_attributes=True)
