"""Add lab_states column to user_study_sync and create lab_telemetry_buckets table."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "user_study_sync",
        sa.Column(
            "lab_states",
            postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )
    op.create_table(
        "lab_telemetry_buckets",
        sa.Column("lab_id", sa.String(120), primary_key=True),
        sa.Column("day", sa.String(10), primary_key=True),
        sa.Column("loads_ok", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("loads_failed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("total_load_ms", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("poe_correct", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("poe_wrong", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("missions_completed", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade():
    op.drop_table("lab_telemetry_buckets")
    op.drop_column("user_study_sync", "lab_states")
