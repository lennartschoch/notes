import { useEditorState, type Editor } from "@tiptap/react";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Undo2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

interface EditorToolbarProps {
  editor: Editor;
  onEditLink: () => void;
  /** True when docked above the mobile virtual keyboard as an accessory bar. */
  dockedBottom?: boolean;
}

interface ToolbarButtonProps {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}

function ToolbarButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: ToolbarButtonProps) {
  return (
    <button
      type="button"
      className={`inline-flex h-10 w-10 flex-none items-center justify-center rounded-lg enabled:hover:bg-slate-100 enabled:active:bg-slate-100 disabled:cursor-default disabled:opacity-35 dark:enabled:hover:bg-slate-800 dark:enabled:active:bg-slate-800 ${
        active
          ? "bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300"
          : "text-slate-800 dark:text-slate-200"
      }`}
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      // Keep the editor selection when tapping a toolbar control.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function EditorToolbar({
  editor,
  onEditLink,
  dockedBottom = false,
}: EditorToolbarProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [fadeLeft, setFadeLeft] = useState(false);
  const [fadeRight, setFadeRight] = useState(false);

  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      strike: current.isActive("strike"),
      code: current.isActive("code"),
      link: current.isActive("link"),
      heading1: current.isActive("heading", { level: 1 }),
      heading2: current.isActive("heading", { level: 2 }),
      bulletList: current.isActive("bulletList"),
      orderedList: current.isActive("orderedList"),
      taskList: current.isActive("taskList"),
      blockquote: current.isActive("blockquote"),
      codeBlock: current.isActive("codeBlock"),
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
    }),
  });

  // Update horizontal overflow fade hints so mobile users always know there are
  // more formatting controls to swipe across.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const sync = () => {
      setFadeLeft(el.scrollLeft > 4);
      setFadeRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      ro.disconnect();
    };
  }, []);

  return (
    <div
      className={`flex items-center bg-white/95 backdrop-blur-sm dark:bg-slate-950/95 ${
        dockedBottom
          ? "border-t border-slate-200 px-1.5 py-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))] dark:border-slate-800"
          : "border-b border-slate-200 px-2 py-1 dark:border-slate-800"
      }`}
      role="toolbar"
      aria-label="Formatting"
      data-docked={dockedBottom ? "bottom" : "top"}
    >
      <div className="relative min-w-0 flex-1">
        <div
          ref={scrollRef}
          className="flex items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <ToolbarButton
            label="Bold"
            active={state.bold}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Italic"
            active={state.italic}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Strikethrough"
            active={state.strike}
            onClick={() => editor.chain().focus().toggleStrike().run()}
          >
            <Strikethrough size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Inline code"
            active={state.code}
            onClick={() => editor.chain().focus().toggleCode().run()}
          >
            <Code size={18} />
          </ToolbarButton>

          <span
            className="mx-1 h-5 w-px flex-none bg-slate-200 dark:bg-slate-800"
            aria-hidden="true"
          />

          <ToolbarButton
            label="Heading 1"
            active={state.heading1}
            onClick={() =>
              editor.chain().focus().toggleHeading({ level: 1 }).run()
            }
          >
            <Heading1 size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Heading 2"
            active={state.heading2}
            onClick={() =>
              editor.chain().focus().toggleHeading({ level: 2 }).run()
            }
          >
            <Heading2 size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Checklist"
            active={state.taskList}
            onClick={() => editor.chain().focus().toggleTaskList().run()}
          >
            <ListChecks size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Bullet list"
            active={state.bulletList}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          >
            <List size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Numbered list"
            active={state.orderedList}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
          >
            <ListOrdered size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Quote"
            active={state.blockquote}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
          >
            <Quote size={18} />
          </ToolbarButton>
          <ToolbarButton
            label="Code block"
            active={state.codeBlock}
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          >
            <SquareCode size={18} />
          </ToolbarButton>
          <ToolbarButton label="Link" active={state.link} onClick={onEditLink}>
            <Link2 size={18} />
          </ToolbarButton>
        </div>

        {fadeLeft && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-white to-transparent dark:from-slate-950"
          />
        )}
        {fadeRight && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-white to-transparent dark:from-slate-950"
          />
        )}
      </div>

      {/* Pinned Undo / Redo so they are never hidden off-screen on narrow phones. */}
      <div className="ml-1 flex flex-none items-center gap-0.5 border-l border-slate-200 pl-1 dark:border-slate-800">
        <ToolbarButton
          label="Undo"
          disabled={!state.canUndo}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo2 size={18} />
        </ToolbarButton>
        <ToolbarButton
          label="Redo"
          disabled={!state.canRedo}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo2 size={18} />
        </ToolbarButton>
      </div>
    </div>
  );
}
