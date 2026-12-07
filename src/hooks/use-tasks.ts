import { useCallback, useEffect, useRef } from 'react';

import { useServerList } from '@/hooks/use-server-list';
import { todayISODate } from '@/utils/dates';
import { MAX_DESCRIPTION_LENGTH, MAX_TITLE_LENGTH } from '@/constants/limits';
import { isFollowUp, nextOccurrence, withSeries } from '@/utils/recurrence';
import { diffTask, revertPatch } from '@/utils/task-patch';
import type { QuadrantId, RepeatRule, TagId, Task } from '@/types/task';

export type TaskDraft = {
  title: string;
  description: string;
  quadrantId: QuadrantId;
  tag: TagId | null;
  dueDate: string | null;
  /** The task's time of day; null means all-day, so alerts use the default reminder time. */
  remindTime: string | null;
  /** Alerts as minutes before the task's time; empty means no reminder. */
  remindOffsets: number[];
  /** Repeats after it's done; ignored (stored as none) when the task has no due date. */
  repeat: RepeatRule | null;
};

/** `remindMe` stays in step with the alerts so older readers (widgets, backups) keep working. */
function reminderFields(draft: TaskDraft) {
  return { remindMe: draft.remindOffsets.length > 0, remindTime: draft.remindTime, remindOffsets: draft.remindOffsets };
}

/** A repeat needs a date to count from. */
const repeatField = (draft: TaskDraft) => (draft.dueDate ? draft.repeat : null);

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const newSeriesId = () => `s-${newId()}`;

const taskPath = (id: string) => `/tasks/${encodeURIComponent(id)}`;

export function useTasks() {
  const { items: tasks, isLoaded, error, pendingWrites, clearError, mutate, refresh } = useServerList<Task>('/tasks');
  const toggledSinceRender = useRef(new Set<string>());
  useEffect(() => {
    toggledSinceRender.current.clear();
  }, [tasks]);

  const insertTask = useCallback(
    (task: Task) =>
      mutate(
        (prev) => [task, ...prev],
        { method: 'POST', path: '/tasks', body: task },
        (prev) => prev.filter((item) => item.id !== task.id),
      ),
    [mutate],
  );

  const addTask = useCallback(
    (draft: TaskDraft) => {
      const title = draft.title.trim().slice(0, MAX_TITLE_LENGTH);
      if (!title) return;
      insertTask(withSeries({
        id: newId(),
        title,
        description: draft.description.trim().slice(0, MAX_DESCRIPTION_LENGTH),
        quadrantId: draft.quadrantId,
        tag: draft.tag,
        dueDate: draft.dueDate,
        ...reminderFields(draft),
        repeat: repeatField(draft),
        seriesId: null,
        repeatAnchor: null,
        done: false,
        completedAt: null,
        createdAt: Date.now(),
      }, newSeriesId));
    },
    [insertTask],
  );

  /** Optimistically replaces task `id` with `change(task)` and PUTs the result. */
  const replaceTask = useCallback(
    (id: string, change: (task: Task) => Task) => {
      const previous = tasks.find((task) => task.id === id);
      if (!previous) return;
      const next = change(previous);
      const patch = diffTask(previous, next);
      if (Object.keys(patch).length === 0) return;
      mutate(
        (prev) => prev.map((task) => (task.id === id ? next : task)),
        { method: 'PATCH', path: taskPath(id), body: patch },
        // Undo only the fields this change set: a later edit to the same task is not lost with it.
        (prev) => prev.map((task) => (task.id === id ? revertPatch(task, previous, next, patch) : task)),
      );
    },
    [tasks, mutate],
  );

  const updateTask = useCallback(
    (id: string, draft: TaskDraft) => {
      const title = draft.title.trim().slice(0, MAX_TITLE_LENGTH);
      if (!title) return;
      replaceTask(id, (task) => {
        // Moving the date in the form starts the series over from the new date; a plain postpone doesn't.
        const dateMoved = draft.dueDate !== task.dueDate;
        return withSeries(
          {
            ...task,
            title,
            description: draft.description.trim().slice(0, MAX_DESCRIPTION_LENGTH),
            quadrantId: draft.quadrantId,
            tag: draft.tag,
            dueDate: draft.dueDate,
            ...reminderFields(draft),
            repeat: repeatField(draft),
            repeatAnchor: dateMoved ? null : task.repeatAnchor,
          },
          newSeriesId,
        );
      });
    },
    [replaceTask],
  );

  const deleteTask = useCallback(
    (id: string) => {
      const removed = tasks.find((task) => task.id === id);
      if (!removed) return;
      mutate(
        (prev) => prev.filter((task) => task.id !== id),
        { method: 'DELETE', path: taskPath(id) },
        (prev) => (prev.some((task) => task.id === id) ? prev : [removed, ...prev]),
      );
    },
    [tasks, mutate],
  );

  /** Puts a just-deleted task back exactly as it was (same id), for the "Undo" after a delete. */
  const restoreTask = useCallback(
    (task: Task) => {
      if (tasks.some((item) => item.id === task.id)) return;
      insertTask(task);
    },
    [tasks, insertTask],
  );

  /**
   * Checks a task off or reopens it. Completing a repeating task also creates its next occurrence;
   * reopening it again (undo) removes that occurrence, unless it has been completed since.
   */
  const toggleTask = useCallback(
    (id: string) => {
      const task = tasks.find((item) => item.id === id);
      if (!task) return;
      // `tasks` is this render's snapshot: a second tap before the next render would act on the
      // same state and, for a repeating task, create its next occurrence twice.
      if (toggledSinceRender.current.has(id)) return;
      toggledSinceRender.current.add(id);
      // A repeating task saved before series existed joins one now, so its follow-up can be told apart.
      const series = withSeries(task, newSeriesId);
      replaceTask(id, (current) => ({
        ...current,
        done: !current.done,
        completedAt: current.done ? null : Date.now(),
        seriesId: series.seriesId,
        repeatAnchor: series.repeatAnchor,
      }));
      if (!task.repeat) return;
      if (task.done) {
        const followUp = tasks
          .filter((candidate) => isFollowUp(task, candidate) && candidate.createdAt >= (task.completedAt ?? 0))
          .sort((a, b) => a.createdAt - b.createdAt)[0];
        if (followUp) deleteTask(followUp.id);
      } else if (!tasks.some((candidate) => isFollowUp(series, candidate))) {
        const next = nextOccurrence(series, newId(), Date.now(), todayISODate());
        if (next) insertTask(next);
      }
    },
    [tasks, replaceTask, deleteTask, insertTask],
  );

  const rescheduleTask = useCallback(
    (id: string, dueDate: string) => replaceTask(id, (task) => ({ ...task, dueDate })),
    [replaceTask],
  );

  const clearCompleted = useCallback(() => {
    for (const task of tasks) if (task.done) deleteTask(task.id);
  }, [tasks, deleteTask]);

  return { tasks, isLoaded, addTask, updateTask, toggleTask, rescheduleTask, deleteTask, restoreTask, clearCompleted, error, pendingWrites, clearError, refresh };
}
