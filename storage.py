"""Saves what the app needs to remember. Given.

With DATABASE_URL set, everything is saved in Postgres (such as Supabase) and survives a restart.
Without it, everything is kept in memory, which is enough for testing on your own computer.
"""
import os

DATABASE_URL = os.getenv("DATABASE_URL")

if DATABASE_URL:
    from psycopg.types.json import Jsonb
    from psycopg_pool import ConnectionPool

    pool = ConnectionPool(DATABASE_URL, kwargs={"autocommit": True, "prepare_threshold": 0}, open=True)
    with pool.connection() as conn:
        conn.execute("""create table if not exists review_app (
            kind text not null, id text not null, data jsonb not null, primary key (kind, id))""")
        conn.execute("alter table review_app enable row level security")
else:
    MEMORY = {}


def get(kind, id):
    if DATABASE_URL:
        with pool.connection() as conn:
            row = conn.execute("select data from review_app where kind = %s and id = %s", (kind, id)).fetchone()
        return row[0] if row else None
    return MEMORY.get((kind, id))


def get_all(kind, prefix):
    """Every item of this kind whose id starts with prefix, as a dictionary from id to data, in one query."""
    if DATABASE_URL:
        with pool.connection() as conn:
            rows = conn.execute("select id, data from review_app where kind = %s and left(id, %s) = %s",
                                (kind, len(prefix), prefix)).fetchall()
        return {id: data for id, data in rows}
    return {id: data for (k, id), data in MEMORY.items() if k == kind and id.startswith(prefix)}


def put(kind, id, data):
    if DATABASE_URL:
        with pool.connection() as conn:
            conn.execute("""insert into review_app (kind, id, data) values (%s, %s, %s)
                on conflict (kind, id) do update set data = excluded.data""", (kind, id, Jsonb(data)))
    else:
        MEMORY[(kind, id)] = data
