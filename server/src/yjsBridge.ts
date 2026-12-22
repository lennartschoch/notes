import { getSchema } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { MarkdownManager } from "@tiptap/markdown";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { StarterKit } from "@tiptap/starter-kit";
import {
  prosemirrorToYXmlFragment,
  updateYFragment,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { YJS_FRAGMENT_NAME } from "shared";

// Headless Markdown <-> Y.XmlFragment bridge using the exact same Tiptap v3
// schema as the browser editor.
//
// Why this lives on the server:
// - Browsers collaborate directly on Yjs binary updates (`Y.XmlFragment`).
// - REST callers, MCP AI agents, note previews, and search speak Markdown.
// - Converting Markdown writes through `updateYFragment` computes minimal
//   structural and character-level CRDT edits against the live `Y.Doc`, so an
//   agent or REST edit never clobbers untouched paragraphs — or even concurrent
//   human keystrokes in the same paragraph.

const extensions = [
  StarterKit.configure({
    undoRedo: false,
    trailingNode: false,
    link: { openOnClick: false },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
];

const schema = getSchema(extensions);
const markdownManager = new MarkdownManager({ extensions });

// Tiptap's Link serializer writes autolinked bare URLs as `[url](url)`.
// Collapse identical `[url](url)` pairs outside fenced code blocks back to the
// bare URL so defused/plain URLs round-trip cleanly in Markdown while still
// rendering as clickable links in the rich editor.
function collapseSelfLinks(markdown: string): string {
  const lines = markdown.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      lines[i] = line.replace(
        /\[((?:https?:\/\/|mailto:)[^\]\s]+)\]\(\1\)/gi,
        "$1",
      );
    }
  }
  return lines.join("\n");
}

export function markdownToProseMirror(markdown: string): ProseMirrorNode {
  const json = markdownManager.parse(markdown);
  return schema.nodeFromJSON(json);
}

export function yDocToMarkdown(ydoc: Y.Doc): string {
  const fragment = ydoc.getXmlFragment(YJS_FRAGMENT_NAME);
  if (fragment.length === 0) return "";
  const pmDoc = yXmlFragmentToProseMirrorRootNode(fragment, schema);
  // A single empty paragraph with no content represents an empty note.
  if (
    pmDoc.childCount === 1 &&
    pmDoc.firstChild?.type.name === "paragraph" &&
    pmDoc.firstChild.content.size === 0
  ) {
    return "";
  }
  return collapseSelfLinks(markdownManager.serialize(pmDoc.toJSON()));
}

export function markdownToYDoc(markdown: string): Y.Doc {
  const ydoc = new Y.Doc();
  if (markdown.length > 0) {
    const pmDoc = markdownToProseMirror(markdown);
    ydoc.transact(() => {
      prosemirrorToYXmlFragment(pmDoc, ydoc.getXmlFragment(YJS_FRAGMENT_NAME));
    }, "markdown-init");
  }
  return ydoc;
}

export function stateFromMarkdown(markdown: string): Uint8Array {
  const ydoc = markdownToYDoc(markdown);
  try {
    return Y.encodeStateAsUpdate(ydoc);
  } finally {
    ydoc.destroy();
  }
}

// Diff `markdown` into an existing `Y.Doc` using `updateYFragment` so only the
// changed nodes and characters emit Yjs operations. Returns the merged binary
// update produced by the diff, or null if the CRDT document did not change.
export function applyMarkdownDiffToYDoc(
  ydoc: Y.Doc,
  markdown: string,
  origin = "markdown-diff",
): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  const capture = (update: Uint8Array) => {
    chunks.push(update);
  };
  ydoc.on("update", capture);
  try {
    const fragment = ydoc.getXmlFragment(YJS_FRAGMENT_NAME);
    if (markdown.length === 0) {
      if (fragment.length > 0) {
        ydoc.transact(() => {
          fragment.delete(0, fragment.length);
        }, origin);
      }
    } else {
      const nextPmDoc = markdownToProseMirror(markdown);
      if (fragment.length === 0) {
        ydoc.transact(() => {
          prosemirrorToYXmlFragment(nextPmDoc, fragment);
        }, origin);
      } else {
        ydoc.transact(() => {
          updateYFragment(ydoc, fragment, nextPmDoc, {
            mapping: new Map(),
            isOMark: new Map(),
          });
        }, origin);
      }
    }
  } finally {
    ydoc.off("update", capture);
  }
  if (chunks.length === 0) return null;
  return chunks.length === 1 ? chunks[0]! : Y.mergeUpdates(chunks);
}
