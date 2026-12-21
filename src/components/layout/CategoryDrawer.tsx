/**
 * 分组抽屉：标题行（箭头 / 图标 / 名称 / 计数）+ 可折叠的笔记列表。
 * 三种抽屉共用同一套骨架，差别只在数据来源与可用的分组操作：
 * - CategoryDrawer：真实分组、「全部笔记」、搜索视图虚拟分组（用 headerTitle / headerIcon 覆盖文案与图标）
 * - UncategorizedDrawer：category_id === null 的笔记
 * - ChildNotesDrawer：category_id 指向已删除分组的遗留笔记
 * 折叠动画走 .drawer-notes-grid 的 grid-template-rows 0fr → 1fr，所以列表节点始终挂载。
 * DrawerNoteItem 上的 data-note-id 是 Sidebar 指针拖拽的锚点，不能去掉。
 */
import { useI18n } from "@/i18n";
import { useEffect, useRef } from 'react';
import type { Note } from "@/interface/note/note";
import type { CategoryDrawerProps } from "@/interface/note/sidebar";
import type { MatchRange, NoteSearchHit } from "@/lib/search/noteSearch";
import { Icon } from '@/components/common/Icon';
import { InlineRenameInput, useInlineRename } from './inlineRename';

/**
 * 抽屉内的单条笔记卡片；收藏视图也用它渲染扁平列表（此时 showIcon 为 true）。
 * 行内只有「打开 / 右键菜单」两种操作：删除、收藏、改名都收进右键菜单，
 * 免得每一行都挂两个 hover 才出现的图标。
 */
/**
 * 把一段文本按命中区间切成「普通 / 命中」交替的片段数组。
 *
 * 用下标切片 + <mark> 而不是往 текст 里塞 HTML 字符串：
 * 正文里本来就可能含 `<`、`&`，拼串渲染既不安全也容易错位。
 */
const highlightSegments = (text: string, ranges: MatchRange[]): React.ReactNode[] => {
  if (ranges.length === 0) return [text];
  const out: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((r, i) => {
    // 区间来自 Markdown（含可选扩展块）原始下标，超出长度切片会被 JS 自动夹住，不会抛错
    if (r.start > cursor) out.push(text.slice(cursor, r.start));
    out.push(
      <mark key={`h-${i}`} className="search-hit">
        {text.slice(r.start, r.end)}
      </mark>,
    );
    cursor = r.end;
  });
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
};

export const DrawerNoteItem: React.FC<{
  note: Note;
  isSelected: boolean;
  isFocused: boolean;
  /** 单击 = 预览标签，双击 = 常驻标签（`mode` 由行内的点击次数决定，见 onClick） */
  onSelectNote: (note: Note, mode?: "preview" | "pinned") => void;
  /**
   * 这一行是否在展开着的抽屉里。同一条笔记同时存在于「全部笔记」和它所属分组的抽屉里，
   * 收起的那个只是高度为 0（节点仍在）。改名框只应出现在看得见的那一行——
   * 否则两行各挂一个输入框，隐藏那个被 blur 后会立刻提交并把改名状态清掉。
   */
  isVisible?: boolean;
  /** 收藏聚合视图：在标题前显示笔记图标 */
  showIcon?: boolean;
  onContextMenu?: (e: React.MouseEvent, note: Note) => void;
  /**
   * 搜索命中信息：给了就在标题 / 摘要上高亮关键词。
   * 只在搜索视图传入——非搜索视图不给，省掉每条笔记都走一次分段。
   */
  hit?: NoteSearchHit;
}> = ({ note, isSelected, isFocused, onSelectNote, isVisible = true, showIcon = false, onContextMenu, hit }) => {
  const { t } = useI18n();
  const itemRef = useRef<HTMLDivElement>(null);
  const rename = useInlineRename();
  const isRenaming =
    rename !== null && rename.target?.kind === "note" && rename.target.note.id === note.id && isVisible;

  // AI 打开笔记时聚焦高亮：延迟 60ms 再滚动，等抽屉展开动画把元素位置定下来，否则会滚偏
  useEffect(() => {
    if (!isFocused) return;
    const timer = window.setTimeout(() => {
      itemRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [isFocused]);

  return (
    <div
      ref={itemRef}
      data-note-id={note.id}
      /*
       * 双击靠 `event.detail` 判断，而不是再挂一个 onDoubleClick：
       * 第一次 click 已经把这篇按预览打开了（可能顺带顶掉上一个预览标签），
       * 第二次 click 走到这里时把它转正即可。用 onDoubleClick 反而不可靠——
       * 打开笔记会触发侧栏滚动高亮，行在两次点击之间挪位，dblclick 可能落到别处。
       */
      onClick={isRenaming ? undefined : (event) => onSelectNote(note, event.detail >= 2 ? "pinned" : "preview")}
      onContextMenu={(e) => onContextMenu?.(e, note)}
      /*
       * 折叠分组里可能有几百条笔记，视口外的行没必要参与布局与绘制。
       * content-visibility 让浏览器跳过离屏行，auto 的 contain-intrinsic-size
       * 会记住上次高度，滚动条不会来回跳。
       */
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 2.5rem' }}
      className={`drawer-note group/note relative pl-3 pr-2 py-1 rounded-lg cursor-pointer border transition-all duration-200 ${
        isSelected
          ? 'bg-primary-100 note-selected-bg border-primary-200'
          : note.is_pinned
            ? 'bg-primary-50/70 hover:bg-primary-50 border-primary-100'
            : 'border-transparent hover:bg-surface/80 hover:border-line/60'
      } ${isFocused && !isSelected ? 'note-focus-ring' : ''}`}
    >
      <div className="flex items-center gap-1.5">
        {showIcon && (
          <Icon
            name="sidebar-note"
            className="w-3 h-3 flex-shrink-0 text-primary-400"
          />
        )}
        <div className="flex-1 min-w-0">
          <h4 className="flex items-center gap-1 text-[12.5px] font-medium truncate leading-snug text-body">
            {/* 加密标记：只在锁定时显示，解锁后不残留；标题始终是明文 */}
            {note.is_locked && (
              <Icon
                name="security-sealed"
                className="w-3 h-3 flex-shrink-0 text-faint"
                title={t('已加密（已锁定）')}
              />
            )}
            <span className={isRenaming ? "min-w-0 flex-1" : "truncate"}>
              {isRenaming ? (
                <InlineRenameInput
                  initial={note.title}
                  onCommit={(value, reason) => rename?.commit({ kind: "note", note }, value, reason)}
                  onCancel={() => rename?.cancel()}
                />
              ) : hit ? (
                highlightSegments(note.title || t("无标题"), hit.titleRanges)
              ) : (
                note.title || t("无标题")
              )}
            </span>
          </h4>
          {/* 搜索视图才有的上下文行：大部分命中都在正文中间，只显示标题等于没告诉用户为什么命中 */}
          {hit && !hit.titleOnly && hit.snippet && (
            <p className="mt-0.5 text-[10.5px] leading-snug truncate text-faint">
              {highlightSegments(hit.snippet, hit.snippetRanges)}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

/**
 * 分组抽屉：真实分组、全部笔记、搜索视图虚拟分组共用。
 * category 为 null 时是虚拟分组，标题与图标必须由 headerTitle / headerIcon 指定。
 */
export const CategoryDrawer: React.FC<CategoryDrawerProps> = ({
  category,
  notes,
  isExpanded,
  isAllNotes,
  selectedNoteId,
  focusNoteId,
  onToggle,
  onSelectNote,
  onCreateNote,
  onContextMenu,
  onNoteContextMenu,
  headerTitle,
  headerIcon,
  hits,
}) => {
  const { t } = useI18n();
  // 搜索视图存在多个 category 为 null 的虚拟分组，用 headerIcon 保证 list id 唯一
  const noteListId = `drawer-notes-${category ? category.id : headerIcon ?? 'all'}`;
  const open = isExpanded;
  /** 已加密且锁定：不能新建笔记（分组标题行仍保留按钮槽位，避免加密后高度跳变） */
  const lockedEncrypted = Boolean(!isAllNotes && category?.is_encrypted && category.is_locked);

  const headerBase =
    `drawer-header relative w-full text-left px-2.5 rounded-lg transition-all duration-200 flex items-center gap-2 group/drawer border ${
      isAllNotes ? 'py-1' : 'py-0'
    }`;
  const activeHeader =
    'text-body hover:bg-surface/80 hover:text-ink border-transparent hover:border-line/60';

  /**
   * 分组名就地改名：只对真实分组生效（「全部笔记 / 未分类 / 未归类」是虚拟分组，没有名字可改）。
   *
   * 改名时把标题行从 <button> 换成 <div>：input 属于交互内容，嵌在 button 里
   * 点一下就会被当成「点了整行」，展开状态跟着乱跳。换成 div 后语义干净，
   * onClick 里再补一道短路，保证改名时怎么点都不会收起分组。
   */
  const rename = useInlineRename();
  const isRenaming =
    !isAllNotes && !!category && rename?.target?.kind === "category" && rename.target.category.id === category.id;
  const HeaderTag: React.ElementType = isRenaming ? "div" : "button";

  return (
    <div
      className="drawer-item"
      onContextMenu={(e) => onContextMenu(e, category)}
    >
      {/* 分组右键：笔记自己的右键会先 stopPropagation，冒泡到这里的只有标题区与空白处 */}
      <HeaderTag
        {...(isRenaming ? {} : { type: "button", "aria-expanded": open, "aria-controls": noteListId })}
        onClick={(e: React.MouseEvent) => {
          // 改名中不响应整行点击（输入框自己也 stopPropagation 了，这里是第二道保险）
          if (isRenaming) return;
          // 点击"新建笔记"图标时只创建笔记，不切换展开状态
          if ((e.target as HTMLElement).closest('[data-drawer-action="create-note"]')) {
            e.stopPropagation();
            onCreateNote();
            return;
          }
          onToggle();
        }}
        className={`${headerBase} ${activeHeader}`}
        title={isRenaming ? undefined : open ? t("收起") : t("展开")}
      >
        {/* 展开箭头 */}
        <Icon
          name="sidebar-chevron-right-bold"
          className={`w-3 h-3 flex-shrink-0 text-faint transition-transform duration-300 ease-spring ${
            open ? 'rotate-90' : ''
          }`}
        />

        <Icon
          name={headerIcon ?? (isAllNotes ? "sidebar-archive" : "sidebar-folder")}
          className="w-4 h-4 flex-shrink-0 text-faint"
        />

        {isRenaming && category ? (
          <InlineRenameInput
            initial={category.name}
            // 高度与只读态一致（13px / leading-tight ≈ 16px），进入改名时分组头不跳
            className="h-4 min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-[13px] font-medium leading-4 text-body outline-none"
            onCommit={(value, reason) => rename?.commit({ kind: "category", category }, value, reason)}
            onCancel={() => rename?.cancel()}
          />
        ) : (
          <span className="text-[13px] leading-tight flex-1 overflow-hidden text-ellipsis whitespace-nowrap min-w-0 font-medium">
            {headerTitle ?? (isAllNotes ? t("全部笔记") : category?.name)}
          </span>
        )}

        {/* 加密分组标记：只在锁定时显示，解锁后不残留；分组名始终是明文 */}
        {lockedEncrypted && (
          <Icon
            name="security-sealed"
            className="w-3 h-3 flex-shrink-0 text-faint"
            title={t('已加密（已锁定）')}
          />
        )}

        {/* 悬停操作按钮（仅分组）。
            锁定的加密分组不能新建笔记，但槽位仍渲染：直接不渲染会让标题行少掉 20px，
            加密后整个分组看起来「矮了一截」。 */}
        {!isAllNotes && category && (
          <span className="flex items-center gap-0.5 flex-shrink-0 text-faint">
            <span
              data-drawer-action={lockedEncrypted ? undefined : "create-note"}
              className={`drawer-create-note p-1 rounded-md transition-opacity ${
                lockedEncrypted
                  ? "opacity-0 pointer-events-none"
                  : "opacity-0 group-hover/drawer:opacity-100"
              }`}
              title={lockedEncrypted ? undefined : t("在此分组新建笔记")}
            >
              <Icon name="sidebar-plus-bold" className="relative z-10 w-3 h-3 pointer-events-none" />
            </span>
          </span>
        )}

        <span className="badge text-[10px] flex-shrink-0 bg-surface-alt text-muted">
          {notes.length}
        </span>
      </HeaderTag>

      {/* 展开区域 */}
      <div
        id={noteListId}
        className={`drawer-notes-grid ${open ? 'is-open' : ''} mt-0.5`}
        aria-hidden={!open}
      >
        <div className="overflow-hidden">
          <div className="pt-0 pb-0.5 pl-2 pr-0.5 ml-3.5 border-l border-line/70">
            {notes.length === 0 ? (
              <p className="text-[11px] text-faint-soft py-0.5 pl-2">{t("暂无笔记")}</p>
            ) : (
              <div className="space-y-0.5 pl-1.5">
                {notes.map((note) => (
                  <DrawerNoteItem
                    key={note.id}
                    note={note}
                    isSelected={selectedNoteId === note.id}
                    isFocused={focusNoteId === note.id}
                    onSelectNote={onSelectNote}
                    isVisible={open}
                    onContextMenu={onNoteContextMenu}
                    hit={hits?.get(note.id)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/** 「未分类」抽屉：只收纳 category_id === null 的笔记，用虚线边框与真实分组区分 */
export const UncategorizedDrawer: React.FC<{
  notes: Note[];
  isExpanded: boolean;
  selectedNoteId: string | null;
  focusNoteId: string | null;
  onToggle: () => void;
  onSelectNote: (note: Note, mode?: "preview" | "pinned") => void;
  onNoteContextMenu?: (e: React.MouseEvent, note: Note) => void;
  /** 分组右键菜单（未分类属于默认分组，同样有菜单） */
  onContextMenu?: (e: React.MouseEvent) => void;
}> = ({
  notes,
  isExpanded,
  selectedNoteId,
  focusNoteId,
  onToggle,
  onSelectNote,
  onNoteContextMenu,
  onContextMenu,
}) => {
  const { t } = useI18n();
  const noteListId = 'drawer-notes-uncategorized';
  const open = isExpanded;
  return (
    <div className="drawer-item" onContextMenu={(e) => onContextMenu?.(e)}>
      {/* 不做 disabled：与普通分组行为一致，空时也能展开看到"暂无笔记" */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={noteListId}
        className={`drawer-header relative w-full text-left px-2.5 py-1 rounded-lg transition-all duration-200 flex items-center gap-2 border border-dashed text-muted hover:bg-surface/80 hover:text-ink border-line-strong/70 hover:border-line-strong`}
        title={open ? t("收起") : t("展开")}
      >
        <Icon
          name="sidebar-chevron-right-bold"
          className={`w-3 h-3 flex-shrink-0 text-faint transition-transform duration-300 ease-spring ${
            open ? 'rotate-90' : ''
          }`}
        />
        <Icon
          name="sidebar-list"
          className="w-4 h-4 flex-shrink-0 text-faint"
        />
        <span className="text-[13px] leading-tight flex-1 truncate font-medium">{t("未分类")}</span>
        <span className="badge text-[10px] flex-shrink-0 bg-surface-alt text-muted">
          {notes.length}
        </span>
      </button>

      <div id={noteListId} className={`drawer-notes-grid ${open ? 'is-open' : ''} mt-0.5`} aria-hidden={!open}>
        <div className="overflow-hidden">
          <div className="pt-0 pb-0.5 pl-2 pr-0.5 ml-3.5 border-l border-line/70">
            {notes.length === 0 ? (
              <p className="text-[11px] text-faint-soft py-0.5 pl-2">{t("暂无笔记")}</p>
            ) : (
              <div className="space-y-0.5 pl-1.5">
                {notes.map((note) => (
                  <DrawerNoteItem
                    key={note.id}
                    note={note}
                    isSelected={selectedNoteId === note.id}
                    isFocused={focusNoteId === note.id}
                    onSelectNote={onSelectNote}
                    isVisible={open}
                    onContextMenu={onNoteContextMenu}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * 「未归类」抽屉：收纳 category_id 指向已删除分组的遗留笔记，
 * 仅在确有此类数据时才由 Sidebar 渲染；它没有分组右键菜单（无处可挂）。
 */
export const ChildNotesDrawer: React.FC<{
  notes: Note[];
  isExpanded: boolean;
  selectedNoteId: string | null;
  focusNoteId: string | null;
  onToggle: () => void;
  onSelectNote: (note: Note, mode?: "preview" | "pinned") => void;
  onNoteContextMenu?: (e: React.MouseEvent, note: Note) => void;
}> = ({
  notes,
  isExpanded,
  selectedNoteId,
  focusNoteId,
  onToggle,
  onSelectNote,
  onNoteContextMenu,
}) => {
  const { t } = useI18n();
  const noteListId = 'drawer-notes-children';
  const open = isExpanded;
  return (
    <div className="drawer-item mt-0.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={noteListId}
        className="drawer-header w-full text-left pl-6 pr-2.5 py-1 rounded-lg transition-all duration-200 flex items-center gap-2 border border-dashed text-faint hover:bg-surface/70 hover:text-body border-line"
        title={open ? t("收起") : t("展开")}
      >
        <Icon
          name="sidebar-chevron-right-bold"
          className={`w-3 h-3 flex-shrink-0 text-faint transition-transform duration-300 ease-spring ${open ? 'rotate-90' : ''}`}
        />
        <span className="text-[11.5px] flex-1 truncate">{t("未归类")}</span>
        <span className="badge text-[10px] flex-shrink-0 bg-surface/70 text-muted">{notes.length}</span>
      </button>

      <div id={noteListId} className={`drawer-notes-grid ${open ? 'is-open' : ''} mt-0.5`} aria-hidden={!open}>
        <div className="overflow-hidden">
          <div className="pt-0.5 pb-0.5 pl-2 pr-0.5 ml-6 border-l border-line/70">
            <div className="space-y-0.5 pl-1.5">
              {notes.map((note) => (
                <DrawerNoteItem
                  key={note.id}
                  note={note}
                  isSelected={selectedNoteId === note.id}
                  isFocused={focusNoteId === note.id}
                  onSelectNote={onSelectNote}
                  isVisible={open}
                  onContextMenu={onNoteContextMenu}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
