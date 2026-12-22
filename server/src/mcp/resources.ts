import {
  ResourceTemplate,
  type McpServer,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { getNote, listNotes } from "../store.js";
import { getTask, listTasks } from "../taskStore.js";
import { noteTitle } from "shared";
import { fullNote, listLines } from "./format.js";
import { fullTask, taskListLines } from "./taskFormat.js";

// Notes and tasks are also exposed as resources, so a client can attach them
// to a prompt as context instead of going through a tool call.

export const NOTES_INDEX_URI = "notes://index";
export const TASKS_INDEX_URI = "tasks://index";

export function registerResources(server: McpServer, email: string): void {
  server.registerResource(
    "notes-index",
    NOTES_INDEX_URI,
    {
      title: "Notes index",
      description:
        "Every note visible to you, newest first, with title, id, visibility and version.",
      mimeType: "text/plain",
    },
    async () => {
      const notes = listNotes(email);
      const text =
        notes.length === 0
          ? `No notes are visible to ${email} yet.`
          : `${notes.length} note(s) visible to ${email}, newest first:\n\n${listLines(notes)}`;
      return {
        contents: [{ uri: NOTES_INDEX_URI, mimeType: "text/plain", text }],
      };
    },
  );

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => ({
        resources: listNotes(email).map((note) => ({
          uri: `note://${note.id}`,
          name: note.id,
          title: noteTitle(note.content),
          mimeType: "text/markdown",
        })),
      }),
    }),
    {
      title: "Note",
      description:
        "One note as markdown, with its id, visibility and version in the header.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const id = String(
        Array.isArray(variables.id) ? variables.id[0] : (variables.id ?? ""),
      );
      const note = getNote(id, email);
      if (!note) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `No note with id "${id}" is visible to ${email}.`,
        );
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: fullNote(note),
          },
        ],
      };
    },
  );

  server.registerResource(
    "tasks-index",
    TASKS_INDEX_URI,
    {
      title: "Tasks index",
      description:
        "Every open task visible to you, sorted by due date/time and priority.",
      mimeType: "text/plain",
    },
    async () => {
      const open = listTasks(email).filter((task) => task.status === "open");
      const text =
        open.length === 0
          ? `No open tasks are visible to ${email}.`
          : `${open.length} open task(s) visible to ${email}:\n\n${taskListLines(open)}`;
      return {
        contents: [{ uri: TASKS_INDEX_URI, mimeType: "text/plain", text }],
      };
    },
  );

  server.registerResource(
    "task",
    new ResourceTemplate("task://{id}", {
      list: async () => ({
        resources: listTasks(email).map((task) => ({
          uri: `task://${task.id}`,
          name: task.id,
          title: task.title,
          mimeType: "text/plain",
        })),
      }),
    }),
    {
      title: "Task",
      description: "One task with schedule, recurrence, subtasks, and version.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = String(
        Array.isArray(variables.id) ? variables.id[0] : (variables.id ?? ""),
      );
      const task = getTask(id, email);
      if (!task) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `No task with id "${id}" is visible to ${email}.`,
        );
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: fullTask(task, email),
          },
        ],
      };
    },
  );
}
