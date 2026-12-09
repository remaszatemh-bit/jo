-- Run this ratings-only migration in the existing Supabase SQL Editor.
-- It does not create or modify any account-related tables.

create table if not exists public.place_ratings (
    place_key text not null check (
        pg_catalog.char_length(pg_catalog.btrim(place_key)) between 1 and 500
    ),
    visitor_id uuid not null,
    rating smallint not null check (rating between 1 and 5),
    created_at timestamptz not null default pg_catalog.now(),
    updated_at timestamptz not null default pg_catalog.now(),
    primary key (place_key, visitor_id)
);

alter table public.place_ratings enable row level security;
revoke all on table public.place_ratings from anon, authenticated;

create or replace function public.submit_public_place_rating(
    p_place_key text,
    p_visitor_id uuid,
    p_rating integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if p_place_key is null
       or pg_catalog.char_length(pg_catalog.btrim(p_place_key)) not between 1 and 500
       or p_visitor_id is null
       or p_rating not between 1 and 5 then
        raise exception 'Invalid place rating' using errcode = '22023';
    end if;

    insert into public.place_ratings (place_key, visitor_id, rating)
    values (pg_catalog.btrim(p_place_key), p_visitor_id, p_rating)
    on conflict (place_key, visitor_id)
    do update set
        rating = excluded.rating,
        updated_at = pg_catalog.now();
end;
$$;

create or replace function public.get_public_place_rating_stats(
    p_place_keys text[]
)
returns table (
    place_key text,
    average_rating numeric,
    rating_count bigint
)
language sql
stable
security definer
set search_path = ''
as $$
    select
        ratings.place_key,
        pg_catalog.round(pg_catalog.avg(ratings.rating)::numeric, 2),
        pg_catalog.count(*)
    from public.place_ratings as ratings
    where pg_catalog.cardinality(p_place_keys) between 1 and 100
      and ratings.place_key = any(p_place_keys)
    group by ratings.place_key;
$$;

revoke all on function public.submit_public_place_rating(text, uuid, integer)
    from public, anon, authenticated;
grant execute on function public.submit_public_place_rating(text, uuid, integer)
    to anon, authenticated;

revoke all on function public.get_public_place_rating_stats(text[])
    from public, anon, authenticated;
grant execute on function public.get_public_place_rating_stats(text[])
    to anon, authenticated;
