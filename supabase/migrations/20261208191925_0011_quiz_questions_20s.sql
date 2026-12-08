-- 0011: quick-wit (quiz) questions get 20 seconds instead of 15.

update public.questions
   set time_limit = 20, updated_at = now()
 where answer_type = 'quiz' and time_limit = 15;

-- admin add/edit and import RPCs: per-type default for quiz 15 → 20
do $$
declare
  f regprocedure;
  def text;
  old_expr constant text := $q$case v_type when 'action' then 30 when 'quiz' then 15 else 30 end$q$;
  new_expr constant text := $q$case v_type when 'action' then 30 when 'quiz' then 20 else 30 end$q$;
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
