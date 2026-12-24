"""password change tracking

Adds two columns to users. Nothing existing is changed or removed: every existing
account keeps its password and is not asked to change it.

Revision ID: a41c2d7e9b10
Revises: 7b012f9893ba
Create Date: 2026-12-25 10:00:00
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "a41c2d7e9b10"
down_revision: Union[str, Sequence[str], None] = "7b012f9893ba"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("password_changed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("must_change_password", sa.Boolean(), server_default=sa.text("false"), nullable=False))


def downgrade() -> None:
    op.drop_column("users", "must_change_password")
    op.drop_column("users", "password_changed_at")
