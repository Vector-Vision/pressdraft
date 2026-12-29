import { localize, message } from '../messages/message.js';
import type { Language, Message } from '../messages/message.js';
import type { BlockEditPlan, BlockEditResult } from './block-edit.js';
import { describeDifference } from './blocks.js';
import type { BlockDifferences } from './blocks.js';
import { describeEditor } from './plan.js';
import type { UploadPlan } from './plan.js';
import type { UploadResult } from './upload.js';

/** An upload plan as text for the person who approves it. */
export function describePlan(plan: UploadPlan, language: Language = 'en'): string {
  const lines: Message[] = [
    message('summary.article', { title: plan.title }),
    message('summary.target', { target: plan.target, url: plan.url }),
    message('summary.result', { result: message(`result.${plan.result}`) }),
  ];
  if (plan.changes.length > 0) {
    lines.push(message('summary.changes', { changes: plan.changes.map((change) => message(`change.${change}`)) }));
  }
  for (const item of plan.items) {
    const values = { action: message(`action.${item.action}`), subject: item.subject };
    lines.push(item.detail ? message('summary.item-detail', { ...values, detail: item.detail }) : message('summary.item', values));
  }
  for (const warning of plan.warnings) lines.push(message('summary.warning', { warning }));
  const writes = plan.result === 'create' || plan.result === 'update';
  const approver = plan.approver ?? message('approver.default');
  const end = writes ? [message('summary.approval', { approver }), message('summary.code', { code: plan.code })] : [message('summary.nothing')];
  // The code is the last line on its own: a person approves it, and an app may pass on only the text shown.
  if (!writes && plan.takenOver && plan.code) end.push(message('summary.code', { code: plan.code }));
  return [...lines.map((line) => localize(line, language)), ...differenceLines(plan.differences, language), ...end.map((line) => localize(line, language))].join('\n');
}

/** The result of an upload as text. The status, ID and link are those WordPress returned. */
export function describeUpload(result: UploadResult, language: Language = 'en'): string {
  const { id, status, link, storedDifferently } = result;
  const values = { id, status, link };
  const lines = [result.result === 'unchanged' ? message('summary.kept', values) : message('summary.uploaded', values)];
  const count = storedDifferently.items.length + storedDifferently.omitted;
  if (count > 0) lines.push(message('summary.warning', { warning: message('upload.filtered', { count }) }));
  return [...lines.map((line) => localize(line, language)), ...differenceLines(storedDifferently, language)].join('\n');
}

/** The plan of a block edit as text for the person who approves it. */
export function describeBlockPlan(plan: BlockEditPlan, language: Language = 'en'): string {
  const { postId: id, postStatus: status, title, block, wordpressEdit } = plan;
  const lines = [message('summary.block', { id, status, title, ...block })];
  if (wordpressEdit) lines.push(message('summary.block-edited', { edit: describeEditor(wordpressEdit) }));
  if (plan.action === 'insert-after') lines.push(message('summary.block-insert'));
  lines.push(message('summary.block-original', { text: plan.original }), message('summary.block-new', { text: plan.replacement }));
  for (const warning of plan.warnings) lines.push(message('summary.warning', { warning }));
  lines.push(message('summary.block-code', { approver: plan.approver ?? message('approver.default') }), message('summary.code', { code: plan.code }));
  return lines.map((line) => localize(line, language)).join('\n');
}

/** The result of a block edit as text. */
export function describeBlockEdit(result: BlockEditResult, language: Language = 'en'): string {
  const { id, status, link, storedDifferently } = result;
  const lines = [message('summary.block-done', { id, status, link })];
  if (!result.otherBlocksUnchanged) lines.push(message('summary.warning', { warning: message('summary.block-others') }));
  const count = storedDifferently.items.length + storedDifferently.omitted;
  if (count > 0) lines.push(message('summary.warning', { warning: message('upload.filtered', { count }) }));
  return [...lines.map((line) => localize(line, language)), ...differenceLines(storedDifferently, language)].join('\n');
}

function differenceLines({ items, omitted }: BlockDifferences, language: Language): string[] {
  const lines = items.map((item) => `- ${describeDifference(item).in(language)}`);
  if (omitted > 0) lines.push(localize(message('summary.omitted', { count: omitted }), language));
  return lines;
}
