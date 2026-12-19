import type { Note } from "@/interface/note/note";

/**
 * 把「刚创建返回的完整笔记」转成 `notes` 列表里的元数据形态。
 *
 * `notes` 列表是不带正文的（`has_content: false`、`content: ""`）：列表渲染与
 * `syncNotes` 都靠这个约定判断「列表项里的 content 不能拿来覆盖编辑器」。
 * 新建接口返回的是带正文的完整对象（`has_content: true`），直接塞进列表的话，
 * 保存一次后 `syncNotes` 会把它当成权威正文把编辑器内容清空——所以入库前必须剥掉。
 */
export function toNoteListEntry(note: Note): Note {
  return {
    ...note,
    content: "",
    excerpt: note.enc_mode === 0 ? note.content.slice(0, 180) : "",
    has_content: false,
  };
}
