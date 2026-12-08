-- 0007: written-answer ("text") questions get 30 seconds instead of 20.
-- Dares (action) stay at 30 s, quick-wit (quiz) at 15 s.

-- 1) existing text questions still on the old default
update public.questions
   set time_limit = 30, updated_at = now()
 where answer_type = 'text' and time_limit = 20;

-- 2) column default for rows inserted without a time
alter table public.questions alter column time_limit set default 30;

-- 3) the admin add/edit and import RPCs fall back to a per-type default:
--    swap only that expression in their current definitions.
do $$
declare
  f regprocedure;
  def text;
  old_expr constant text := $q$case v_type when 'action' then 30 when 'quiz' then 15 else 20 end$q$;
  new_expr constant text := $q$case v_type when 'action' then 30 when 'quiz' then 15 else 30 end$q$;
begin
  foreach f in array array[
    'public.admin_upsert_question(uuid, text, text, text, text, integer, text[], boolean, boolean)'::regprocedure,
    'public.admin_import_questions(jsonb, boolean)'::regprocedure
  ] loop
    def := pg_get_functiondef(f);
    if position(old_expr in def) = 0 then
      raise exception 'default-time expression not found in %', f;
    end if;
    execute replace(def, old_expr, new_expr);
  end loop;
end $$;
