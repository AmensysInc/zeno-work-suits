"""Public guest links for meetings, and the lobby of guests asking to join."""

from alembic import op
import sqlalchemy as sa

revision = "p0i4_meeting_guests"
down_revision = "o9h3_meeting_series_chat"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("meetings", sa.Column("guest_code", sa.String(length=32), nullable=True))
    op.create_index("ix_meetings_guest_code", "meetings", ["guest_code"])

    op.create_table(
        "meeting_guests",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("meeting_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("key_hash", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_by_id", sa.Integer(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["meeting_id"], ["meetings.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["decided_by_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_meeting_guests_meeting_id", "meeting_guests", ["meeting_id"])


def downgrade():
    op.drop_index("ix_meeting_guests_meeting_id", table_name="meeting_guests")
    op.drop_table("meeting_guests")
    op.drop_index("ix_meetings_guest_code", table_name="meetings")
    op.drop_column("meetings", "guest_code")
