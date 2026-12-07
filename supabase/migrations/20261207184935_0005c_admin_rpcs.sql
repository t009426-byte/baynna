create or replace function public._norm_category(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when k in ('truth', 'صراحه', 'الصراحه') then 'truth'
    when k in ('dare', 'جراه', 'الجراه', 'تحدي') then 'dare'
    when k in ('meet', 'تعارف', 'التعارف') then 'meet'
    when k in ('confess', 'اعترافات', 'اعتراف', 'الاعترافات') then 'confess'
    when k in ('fun', 'ضحك', 'الضحك') then 'fun'
    when k in ('mind', 'سرعه بديهه', 'بديهه', 'سرعه البديهه', 'ذكاء', 'الغاز') then 'mind'
  end
  from (select public._content_norm(p) k) t;
$$;
create or replace function public._norm_level(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when k in ('light', '1', 'خفيف') then 'light'
    when k in ('medium', '2', 'متوسط') then 'medium'
    when k in ('bold', '3', 'جريء', 'جري', 'جرئ') then 'bold'
  end
  from (select public._content_norm(p) k) t;
$$;
create or replace function public._norm_type(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when k in ('', 'text', 'answer', 'نص', 'اجابه', 'كتابه') then 'text'
    when k in ('action', 'تحدي', 'فعل', 'تنفيذ') then 'action'
    when k in ('quiz', 'لغز', 'اختبار', 'سؤال') then 'quiz'
  end
  from (select public._content_norm(coalesce(p, '')) k) t;
$$;

create or replace function public.admin_whoami()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('user_id', auth.uid(), 'is_admin', public.is_admin());
$$;

create or replace function public.admin_stats()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _require_admin();
  return jsonb_build_object(
    'total',    (select count(*) from questions),
    'active',   (select count(*) from questions where is_active),
    'rounds',   (select count(*) from game_rounds),
    'games',    (select count(distinct game_id) from game_rounds),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'level', level,
                       'total', n, 'active', a) order by category, array_position(array['light','medium','bold'], level)), '[]')
                      from (select category, level, count(*) n, count(*) filter (where is_active) a
                              from questions group by 1, 2) t),
    'most_used', (select coalesce(jsonb_agg(row_to_json(t) order by t.times_used desc), '[]') from (
                    select id, content, category, level, times_used, times_skipped from questions
                     where times_used > 0 order by times_used desc, created_at limit 10) t),
    'most_skipped', (select coalesce(jsonb_agg(row_to_json(t) order by t.times_skipped desc, t.skip_rate desc), '[]') from (
                    select id, content, category, level, times_used, times_skipped, is_active,
                           round(times_skipped::numeric / greatest(times_used * 2, 1), 2) as skip_rate
                      from questions where times_skipped > 0
                     order by times_skipped desc, times_used asc limit 20) t)
  );
end $$;

create or replace function public.admin_list_questions(
  p_search text default null, p_category text default null, p_level text default null,
  p_active boolean default null, p_type text default null,
  p_sort text default 'newest', p_page int default 1, p_page_size int default 50)
returns jsonb language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_q text := nullif(_content_norm(p_search), '');
  v_size int := least(greatest(coalesce(p_page_size, 50), 1), 200);
  v_page int := greatest(coalesce(p_page, 1), 1);
  v_total int; v_rows jsonb;
begin
  perform _require_admin();
  if v_q is not null then v_q := '%' || replace(replace(v_q, '%', ''), '_', '') || '%'; end if;

  select count(*) into v_total from questions x
   where (p_category is null or x.category = p_category)
     and (p_level is null or x.level = p_level)
     and (p_active is null or x.is_active = p_active)
     and (p_type is null or x.answer_type = p_type)
     and (v_q is null or x.content_norm like v_q);

  select coalesce(jsonb_agg(row_to_json(t)), '[]') into v_rows from (
    select x.id, x.content, x.category, x.level, x.answer_type, x.time_limit, x.is_active,
           x.accepted_answers, x.created_at, x.updated_at, x.times_used, x.times_skipped
      from questions x
     where (p_category is null or x.category = p_category)
       and (p_level is null or x.level = p_level)
       and (p_active is null or x.is_active = p_active)
       and (p_type is null or x.answer_type = p_type)
       and (v_q is null or x.content_norm like v_q)
     order by
       case when p_sort = 'most_used'    then x.times_used end desc nulls last,
       case when p_sort = 'most_skipped' then x.times_skipped end desc nulls last,
       case when p_sort = 'oldest'       then x.created_at end asc,
       case when p_sort = 'content'      then x.content_norm end asc,
       x.created_at desc, x.id
     limit v_size offset (v_page - 1) * v_size) t;

  return jsonb_build_object('total', v_total, 'page', v_page, 'page_size', v_size, 'rows', v_rows);
end $$;

-- similar existing questions (trigram similarity on the normalised text)
create or replace function public._similar_questions(p_content text, p_exclude uuid, p_threshold real default 0.6)
returns jsonb language sql stable set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'content', content, 'category', category,
                                               'similarity', round(sim::numeric, 2)) order by sim desc), '[]')
  from (select x.id, x.content, x.category, similarity(x.content_norm, _content_norm(p_content)) sim
          from questions x
         where x.content_norm % _content_norm(p_content)
           and (p_exclude is null or x.id <> p_exclude)
         order by sim desc limit 5) t
  where sim >= p_threshold;
$$;

create or replace function public.admin_upsert_question(
  p_id uuid, p_content text, p_category text, p_level text, p_answer_type text default 'text',
  p_time_limit int default null, p_accepted text[] default null, p_is_active boolean default true,
  p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_content text := btrim(regexp_replace(coalesce(p_content, ''), '\s+', ' ', 'g'));
  v_cat text := _norm_category(p_category);
  v_lvl text := _norm_level(p_level);
  v_type text := _norm_type(p_answer_type);
  v_acc text[] := array(select btrim(a) from unnest(coalesce(p_accepted, '{}')) a where btrim(a) <> '');
  v_time int; v_dup questions; v_sim jsonb; v_id uuid;
begin
  perform _require_admin();
  if char_length(v_content) < 3 or char_length(v_content) > 300 then
    return jsonb_build_object('ok', false, 'error', 'invalid_content');
  end if;
  if v_cat is null then return jsonb_build_object('ok', false, 'error', 'invalid_category'); end if;
  if v_lvl is null then return jsonb_build_object('ok', false, 'error', 'invalid_level'); end if;
  if v_type is null then return jsonb_build_object('ok', false, 'error', 'invalid_type'); end if;
  if v_type = 'quiz' and coalesce(array_length(v_acc, 1), 0) = 0 then
    return jsonb_build_object('ok', false, 'error', 'quiz_needs_answers');
  end if;
  v_time := coalesce(p_time_limit, case v_type when 'action' then 30 when 'quiz' then 15 else 20 end);
  if v_time not between 5 and 120 then return jsonb_build_object('ok', false, 'error', 'invalid_time'); end if;

  select * into v_dup from questions where content_key = _content_key(v_content) and (p_id is null or id <> p_id);
  if v_dup.id is not null then
    return jsonb_build_object('ok', false, 'error', 'duplicate',
                              'matches', jsonb_build_array(jsonb_build_object('id', v_dup.id, 'content', v_dup.content, 'similarity', 1)));
  end if;
  if not p_force then
    v_sim := _similar_questions(v_content, p_id, 0.6);
    if jsonb_array_length(v_sim) > 0 then
      return jsonb_build_object('ok', false, 'error', 'similar', 'matches', v_sim);
    end if;
  end if;

  if p_id is null then
    insert into questions (content, category, level, answer_type, time_limit, accepted_answers, is_active)
    values (v_content, v_cat, v_lvl, v_type, v_time, case when v_type = 'quiz' then v_acc end, coalesce(p_is_active, true))
    returning id into v_id;
  else
    update questions set content = v_content, category = v_cat, level = v_lvl, answer_type = v_type,
                         time_limit = v_time, accepted_answers = case when v_type = 'quiz' then v_acc end,
                         is_active = coalesce(p_is_active, is_active), updated_at = now()
     where id = p_id returning id into v_id;
    if v_id is null then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.admin_set_active(p_ids uuid[], p_active boolean)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform _require_admin();
  update questions set is_active = p_active, updated_at = now() where id = any(p_ids) and is_active <> p_active;
  get diagnostics n = row_count;
  return n;
end $$;

-- hard delete only for never-played questions (history keeps its foreign keys); otherwise deactivate
create or replace function public.admin_delete_question(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _require_admin();
  if exists (select 1 from game_rounds where question_id = p_id) then
    return jsonb_build_object('ok', false, 'error', 'question_in_use');
  end if;
  delete from questions where id = p_id;
  return jsonb_build_object('ok', found);
end $$;

-- bulk import: [{content, category, level, answer_type?, time_limit?, accepted_answers?, is_active?}, …]
-- category/level/type accept English keys or Arabic names. Returns per-row outcome.
create or replace function public.admin_import_questions(p_rows jsonb, p_skip_similar boolean default true)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  e jsonb; i int := 0;
  v_content text; v_cat text; v_lvl text; v_type text; v_time int; v_acc text[]; v_active boolean;
  v_inserted int := 0; v_dupes jsonb := '[]'; v_similar jsonb := '[]'; v_invalid jsonb := '[]';
  v_existing questions; v_sim jsonb; v_raw_acc jsonb;
begin
  perform _require_admin();
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid_import'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'too_many_rows'; end if;

  for e in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_content := btrim(regexp_replace(coalesce(e->>'content', ''), '\s+', ' ', 'g'));
    v_cat  := _norm_category(e->>'category');
    v_lvl  := _norm_level(e->>'level');
    v_type := _norm_type(e->>'answer_type');
    v_raw_acc := e->'accepted_answers';
    v_acc := case
      when jsonb_typeof(v_raw_acc) = 'array' then array(select btrim(x) from jsonb_array_elements_text(v_raw_acc) x where btrim(x) <> '')
      when jsonb_typeof(v_raw_acc) = 'string' then array(select btrim(x) from regexp_split_to_table(v_raw_acc #>> '{}', '\s*[|،,]\s*') x where btrim(x) <> '')
      else '{}' end;
    begin
      v_active := coalesce((e->>'is_active')::boolean, true);
    exception when others then v_active := true;
    end;
    begin
      v_time := coalesce(nullif(e->>'time_limit', '')::int, case v_type when 'action' then 30 when 'quiz' then 15 else 20 end);
    exception when others then v_time := -1;
    end;

    if char_length(v_content) < 3 or char_length(v_content) > 300 then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_content', 'content', left(v_content, 80)); continue;
    elsif v_cat is null then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_category', 'content', left(v_content, 80)); continue;
    elsif v_lvl is null then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_level', 'content', left(v_content, 80)); continue;
    elsif v_type is null then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_type', 'content', left(v_content, 80)); continue;
    elsif v_type = 'quiz' and coalesce(array_length(v_acc, 1), 0) = 0 then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'quiz_needs_answers', 'content', left(v_content, 80)); continue;
    elsif v_time not between 5 and 120 then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_time', 'content', left(v_content, 80)); continue;
    end if;

    select * into v_existing from questions where content_key = _content_key(v_content);
    if v_existing.id is not null then
      v_dupes := v_dupes || jsonb_build_object('row', i, 'content', left(v_content, 80), 'existing', v_existing.content);
      continue;
    end if;
    if p_skip_similar then
      v_sim := _similar_questions(v_content, null, 0.75);
      if jsonb_array_length(v_sim) > 0 then
        v_similar := v_similar || jsonb_build_object('row', i, 'content', left(v_content, 80), 'existing', v_sim->0->>'content',
                                                     'similarity', v_sim->0->'similarity');
        continue;
      end if;
    end if;

    insert into questions (content, category, level, answer_type, time_limit, accepted_answers, is_active)
    values (v_content, v_cat, v_lvl, v_type, v_time, case when v_type = 'quiz' then v_acc end, v_active);
    v_inserted := v_inserted + 1;
  end loop;

  return jsonb_build_object('received', i, 'inserted', v_inserted,
                            'duplicates', v_dupes, 'similar', v_similar, 'invalid', v_invalid);
end $$;

-- near-duplicate pairs across the whole bank (GIN trigram index → fine for thousands of rows)
create or replace function public.admin_find_duplicates(p_threshold real default 0.5, p_limit int default 200)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _require_admin();
  perform set_config('pg_trgm.similarity_threshold', greatest(least(coalesce(p_threshold, 0.5), 1), 0.2)::text, true);
  return (select coalesce(jsonb_agg(row_to_json(t) order by t.similarity desc), '[]') from (
    select a.id as a_id, a.content as a_content, a.category as a_category, a.is_active as a_active, a.times_used as a_used,
           b.id as b_id, b.content as b_content, b.category as b_category, b.is_active as b_active, b.times_used as b_used,
           round(similarity(a.content_norm, b.content_norm)::numeric, 2) as similarity
      from questions a
      join questions b on a.content_norm % b.content_norm and a.id < b.id
     order by similarity(a.content_norm, b.content_norm) desc
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)) t);
end $$;

-- ─────────────── permissions ───────────────
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.server_now() to anon, authenticated;
grant execute on function
  public.is_room_member(uuid),
  public.save_profile(text, text, text, text),
  public.create_room(text[], int, int),
  public.join_room(text),
  public.update_settings(uuid, text[], int, int),
  public.set_ready(uuid, boolean),
  public.submit_answer(uuid, text, boolean),
  public.tick(uuid),
  public.press_next(uuid),
  public.dispute_answer(uuid),
  public.confirm_dare(uuid, boolean),
  public.leave_room(uuid),
  public.request_rematch(uuid),
  public.block_user(uuid),
  public.unblock_user(uuid),
  public.report_user(uuid, uuid, text, text),
  public.get_room_state(uuid),
  public.get_next_question(uuid, text[], text[]),
  public.resolve_exhausted(uuid, text, text[]),
  public.question_counts(),
  public.admin_whoami(),
  public.admin_stats(),
  public.admin_list_questions(text, text, text, boolean, text, text, int, int),
  public.admin_upsert_question(uuid, text, text, text, text, int, text[], boolean, boolean),
  public.admin_set_active(uuid[], boolean),
  public.admin_delete_question(uuid),
  public.admin_import_questions(jsonb, boolean),
  public.admin_find_duplicates(real, int)
to authenticated;
