from contextlib import contextmanager

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import settings

# Read-only service: every connection is opened in a read-only transaction mode.
pool = ConnectionPool(
    settings.database_url.split("?")[0],
    min_size=1,
    max_size=settings.db_pool_max,
    kwargs={"row_factory": dict_row, "options": "-c default_transaction_read_only=on"},
    open=False,
)


@contextmanager
def cursor():
    with pool.connection() as conn, conn.cursor() as cur:
        yield cur
