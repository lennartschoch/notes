import type { Task } from "shared";
import { taskChanged } from "./mcp/hub.js";
import {
  completeTask as storeCompleteTask,
  createTask as storeCreateTask,
  deleteTask as storeDeleteTask,
  setTaskVisibility as storeSetTaskVisibility,
  updateTask as storeUpdateTask,
  type CreateTaskInput,
  type TaskCompleteResult,
  type TaskUpdateResult,
  type UpdateTaskPatch,
} from "./taskStore.js";
import { liveTaskChanged, liveTaskGone } from "./ws.js";
import type { Actor, Visibility } from "./types.js";

// Single write path for tasks shared by REST routes and MCP tools so both
// surfaces emit identical MCP resource notifications and live WebSocket pushes.

export async function createTask(
  input: CreateTaskInput,
  actor: Actor,
): Promise<Task> {
  const task = await storeCreateTask(input, actor.email);
  taskChanged(task.id);
  liveTaskChanged(task.id);
  return task;
}

export async function updateTask(
  id: string,
  patch: UpdateTaskPatch,
  version: number | undefined,
  actor: Actor,
): Promise<TaskUpdateResult> {
  const result = await storeUpdateTask(id, patch, version, actor.email);
  if (result.status === "ok") {
    taskChanged(result.task.id);
    liveTaskChanged(result.task.id);
  }
  return result;
}

export async function completeTask(
  id: string,
  completed: boolean,
  version: number | undefined,
  actor: Actor,
  todayIso?: string,
): Promise<TaskCompleteResult> {
  const result = await storeCompleteTask(
    id,
    completed,
    version,
    actor.email,
    todayIso,
  );
  if (result.status === "ok") {
    taskChanged(result.task.id);
    liveTaskChanged(result.task.id);
    if (result.nextTask) {
      taskChanged(result.nextTask.id);
      liveTaskChanged(result.nextTask.id);
    }
  }
  return result;
}

export async function setTaskVisibility(
  id: string,
  visibility: Visibility,
  actor: Actor,
): Promise<Task | undefined> {
  const task = await storeSetTaskVisibility(id, visibility, actor.email);
  if (task) {
    taskChanged(id);
    liveTaskChanged(id);
  }
  return task;
}

export async function deleteTask(id: string, actor: Actor): Promise<boolean> {
  const removed = await storeDeleteTask(id, actor.email);
  if (removed) {
    taskChanged(id);
    liveTaskGone(id);
  }
  return removed;
}
