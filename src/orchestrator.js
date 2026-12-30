export async function executePlan(plan, execute, { signal, report }) {
  const outputs = [];
  const tasks = plan.tasks.map((task) => ({ ...task, status: "pending" }));
  const publish = (stage) => report(stage, { taskPlan: tasks.map((task) => ({ ...task })), outputs: outputs.map((output) => ({ ...output })), reason: plan.reason });
  publish("Plan ready");
  for (const task of tasks) {
    signal.throwIfAborted();
    const dependency = outputs.find((output) => output.id === task.reference);
    if (dependency && dependency.status !== "complete") {
      task.status = "error";
      outputs.push({ id: task.id, tool: task.tool, status: "error", error: "The reference step failed, so this step could not run." });
      publish("Reference unavailable");
      continue;
    }
    const started = Date.now();
    task.status = "running";
    publish(`Working on ${task.tool}`);
    try {
      const result = await execute(task, dependency?.result);
      signal.throwIfAborted();
      task.status = "complete";
      outputs.push({ id: task.id, tool: task.tool, status: "complete", result, elapsedMs: Date.now() - started });
    } catch (error) {
      if (signal.aborted) throw error;
      task.status = "error";
      outputs.push({ id: task.id, tool: task.tool, status: "error", error: error.message, elapsedMs: Date.now() - started });
    }
    publish(`${task.tool} ${task.status === "complete" ? "complete" : "failed"}`);
  }
  return { provider: "auto", model: "Auto", route: "plan", reason: plan.reason, outputs };
}
