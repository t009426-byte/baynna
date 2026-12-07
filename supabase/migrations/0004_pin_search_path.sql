-- security advisor: pin search_path on helper functions
alter function public.server_now() set search_path = public;
alter function public._uid() set search_path = public;
alter function public._bump(uuid) set search_path = public;
alter function public._clean_categories(text[]) set search_path = public;
alter function public.normalize_answer(text) set search_path = public;
alter function public._answer_key(text) set search_path = public;
alter function public._quiz_correct(text, text[]) set search_path = public;
alter function public._answer_problem(text) set search_path = public;
