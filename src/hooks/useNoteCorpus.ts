/**
 * 全库正文语料：只在需要"扫全文"时才拉取（侧栏搜索、命令面板跳转、AI 搜索工具）。
 *
 * 列表接口不再下发正文，正常浏览只拿元数据；一旦进入搜索态，就在这里按需取一次
 * 带正文的列表并按会话缓存，后续输入直接本地匹配。数据变更后由调用方失效。
 */
import { useEffect, useState } from "react";
import type { Note } from "@/interface/note/note";
import * as notesApi from "@/api/note/notes";

let corpus: Note[] | null = null;
let pending: Promise<Note[]> | null = null;
let revision = 0;
const listeners = new Set<() => void>();

const publish = () => listeners.forEach((listener) => listener());

/** 数据可能已变化（保存、删除、AI 改库）时调用：下次搜索重新拉取 */
export const invalidateNoteCorpus = () => {
  corpus = null;
  revision += 1;
  publish();
};

const loadCorpus = (): Promise<Note[]> => {
  if (corpus) return Promise.resolve(corpus);
  if (!pending) {
    pending = notesApi
      .getNotesWithContent(null, "updated_at", "desc")
      .then((list) => {
        corpus = list;
        return list;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
};

/**
 * @param enabled 是否处于需要全文的场景（搜索框有输入 / 命令面板展开 / AI 工具执行）
 * @returns corpus 为 null 表示还没拉到；加载失败也保持 null，调用方可退回元数据列表
 */
export const useNoteCorpus = (enabled: boolean) => {
  const [snapshot, setSnapshot] = useState(() => ({ list: corpus, revision }));

  useEffect(() => {
    const sync = () =>
      setSnapshot((prev) =>
        prev.list === corpus && prev.revision === revision ? prev : { list: corpus, revision },
      );
    listeners.add(sync);
    sync();
    if (enabled && !corpus) {
      void loadCorpus().then(sync, () => {});
    }
    return () => {
      listeners.delete(sync);
    };
  }, [enabled]);

  return { corpus: enabled ? snapshot.list : null, loading: enabled && snapshot.list === null };
};
