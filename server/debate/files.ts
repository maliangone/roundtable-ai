import { getDb, getTurnById } from "../db.ts";
import { markdownDocument, type ProjectFile } from "../../shared/markdown.ts";

// Resolve virtual files from their owning turn. Never use model text as a path.
// The index reads metadata only, including for projects with long transcripts.
const query = `SELECT t.id, t.model, t.display_name, t.anonymous_label, t.round_type, t.round_number,
  d.title, d.language, json_extract(d.studio_json, '$.maskIdentities') AS masked,
  json_extract(t.markdown_json, '$.title') AS noteTitle
  FROM turns t JOIN debates d ON d.id=t.debate_id
  WHERE d.project_id=? AND d.use_project_memory=1 AND t.status='done' AND t.round_type!='human'`;
type Row = {
  id: string; model: string | null; display_name: string; anonymous_label: string | null;
  round_type: string; round_number: number; title: string; language: string; masked: number; noteTitle: string | null;
};

function describe(row: Row, note: boolean): ProjectFile {
  const en = row.language === "en";
  const role = row.round_type === "synthesis" ? (en ? "Summary" : "总结")
    : row.round_type === "chair_chat" ? (en ? "Chair" : "主持人") : "R" + row.round_number;
  const provider = row.display_name.replace(/ · (Chair|Synthesizer|主持人|综合官)$/, "");
  const folder = row.masked ? row.anonymous_label || (en ? "Anonymous" : "匿名席位")
    : [provider, row.model].filter(Boolean).join(" · ");
  return { id: row.id, folder, note, title: [row.title, role, note ? row.noteTitle : row.anonymous_label].filter(Boolean).join(" · ") };
}

export function listProjectFiles(project: string) {
  const rows = getDb().query(query + " ORDER BY t.created_at DESC").all(project) as Row[];
  return rows.flatMap(row => row.noteTitle ? [describe(row, true), describe(row, false)] : [describe(row, false)]);
}

export function readProjectFile(project: string, id: string, note: boolean) {
  const row = getDb().query(query + " AND t.id=?").get(project, id) as Row | null;
  if (!row || (note && !row.noteTitle)) return null;
  const turn = getTurnById(id)!;
  const file = describe(row, note);
  const body = note ? (getDb().query("SELECT json_extract(markdown_json, '$.body') AS body FROM turns WHERE id=?").get(id) as { body: string }).body : turn.content;
  const sources = [...turn.citations, ...turn.toolEvents.flatMap(e => e.status === "done" ? e.urls ?? [] : [])];
  return markdownDocument(file.title, file.folder + "\n\n" + body, sources, row.language === "en");
}

// Only expose the same provider/model's notes from other discussions.
// Prompt-local handles cannot address arbitrary turn IDs or filesystem paths.
export function priorNotes(project: string, debate: string, provider: string, model: string) {
  return getDb().query(`SELECT json_extract(t.markdown_json, '$.title') AS title,
    substr(json_extract(t.markdown_json, '$.body'), 1, 3000) AS body
    FROM turns t JOIN debates d ON d.id=t.debate_id
    WHERE d.project_id=? AND d.id!=? AND d.use_project_memory=1 AND t.status='done'
    AND t.provider_id=? AND t.model=? AND t.markdown_json IS NOT NULL
    ORDER BY t.created_at DESC, t.id LIMIT 3`).all(project, debate, provider, model) as { title: string; body: string }[];
}
