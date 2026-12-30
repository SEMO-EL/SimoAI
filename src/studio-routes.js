import { StudioStore, previewDocument, projectZip } from "./studio.js";
export const studioStore = new StudioStore();
export async function studioRoute(req, res, { sendJson, readJsonBody, jobs, voiceActive, port }) {
  if (!req.url?.startsWith("/api/studio")) return false;
  const allowed = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!allowed.includes(req.headers.host) || (req.headers.origin && !allowed.map(h=>`http://${h}`).includes(req.headers.origin)) || req.headers["sec-fetch-site"] === "cross-site") { sendJson(res,403,{error:"Open Build Studio from SimoAI."}); return true; }
  const url = new URL(req.url, `http://127.0.0.1:${port}`), path = url.pathname;
  const respond = data => sendJson(res,200,data);
  if (path === "/api/studio/projects" && req.method === "GET") respond(await studioStore.list());
  else if (path === "/api/studio/projects" && req.method === "POST") respond(await studioStore.save(await readJsonBody(req)));
  else if (path === "/api/studio/preview" && req.method === "POST") {
    const body = await readJsonBody(req);
    respond({ html: previewDocument(body.files,body.entry,String(body.token || "").slice(0,100)) });
  } else {
    const match = path.match(/^\/api\/studio\/projects\/([a-f0-9-]{36})(?:\/(build|export|restore))?$/);
    if (!match) { sendJson(res,404,{error:"Studio route not found."}); return true; }
    const project = await studioStore.get(match[1]);
    if (!match[2] && req.method === "GET") respond(project);
    else if (match[2] === "build" && req.method === "POST") {
      if (voiceActive()) { sendJson(res,409,{error:"End the voice conversation before building."}); return true; }
      const body = await readJsonBody(req);
      if (typeof body.instruction !== "string" || !body.instruction.trim() || body.instruction.length > 6000 || (body.errors !== undefined && (!Array.isArray(body.errors) || body.errors.length>10 || body.errors.some(e=>typeof e!=="string" || e.length>1000)))) { sendJson(res,400,{error:"Provide a prompt up to 6,000 characters and at most 10 browser errors."}); return true; }
      if (body.expectedRevision !== project.revision) { sendJson(res,409,{error:"Reload the project before building."}); return true; }
      sendJson(res,202,jobs.create({ operation:"studio", projectId:project.id, expectedRevision:body.expectedRevision, instruction:body.instruction, errors:body.errors || [] }));
    } else if (match[2] === "restore" && req.method === "POST") {
      const body = await readJsonBody(req), version = project.versions.find(v=>v.revision===body.revision);
      if (!version) { sendJson(res,404,{error:"Version not found."}); return true; }
      respond(await studioStore.save({ id:project.id,expectedRevision:body.expectedRevision,title:project.title,files:version.files,entry:version.entry,note:`Restored version ${version.revision}` }));
    } else if (match[2] === "export" && req.method === "GET") {
      const version = url.searchParams.has("version") ? project.versions.find(v=>v.revision===Number(url.searchParams.get("version"))) : project.versions.at(-1);
      if (!version) { sendJson(res,404,{error:"Version not found."}); return true; }
      res.writeHead(200,{"Content-Type":"application/zip","Content-Disposition":'attachment; filename="simoai-project.zip"',"Cache-Control":"no-store"}); res.end(projectZip(version.files));
    } else sendJson(res,405,{error:"Method not allowed."});
  }
  return true;
}
