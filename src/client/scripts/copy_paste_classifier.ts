import {
  incrementCopyPasteBreakdown,
  type CopyPasteBreakdown,
  type CopyPasteCategory,
} from '../../shared/types/copy_paste_breakdown';
import type { BlockedOperation } from './text_input_guard';

/**
 * 抑止したコピー・ペーストを、文字数に応じてコピー・ペースト内訳（9-5章, 11-2章 V列）の区分へ分類する。
 */

/** 「10文字未満」と「10文字以上」の境界。 */
const SHORT_TEXT_MAX_EXCLUSIVE = 10;

/** 「30文字未満」と「30文字以上」の境界。 */
const LONG_TEXT_MIN_INCLUSIVE = 30;

/** 文字数による3段階の区分（短い順）。 */
type LengthCategories = readonly [CopyPasteCategory, CopyPasteCategory, CopyPasteCategory];

const QUESTION_TEXT_COPY_CATEGORIES: LengthCategories = [
  '問題文10文字未満コピー',
  '問題文10文字以上30文字未満コピー',
  '問題文30文字以上コピー',
];

const EXTERNAL_PASTE_CATEGORIES: LengthCategories = [
  '外部から10文字未満ペースト',
  '外部から10文字以上30文字未満ペースト',
  '外部から30文字以上ペースト',
];

/**
 * 文字数を数える。前後の空白・改行は除き、サロゲートペア（絵文字等）も1文字として数える。
 */
export const countCharacters = (text: string): number => Array.from(text.trim()).length;

/** 文字数から3段階の区分を決める。0文字の場合は区分なし（undefined）。 */
const classifyByLength = (
  length: number,
  categories: LengthCategories,
): CopyPasteCategory | undefined => {
  const [shortCategory, middleCategory, longCategory] = categories;
  if (length <= 0) {
    return undefined;
  }
  if (length < SHORT_TEXT_MAX_EXCLUSIVE) {
    return shortCategory;
  }
  if (length < LONG_TEXT_MIN_INCLUSIVE) {
    return middleCategory;
  }
  return longCategory;
};

/**
 * 抑止した操作を内訳の区分へ分類する。問題文のコピーと外部からのペースト以外、
 * および0文字（空の選択・文字列でない貼り付け等）の場合は区分なし（undefined）。
 */
export const classifyBlockedOperation = (
  operation: BlockedOperation,
): CopyPasteCategory | undefined => {
  switch (operation.type) {
    case 'questionTextCopy':
      return classifyByLength(countCharacters(operation.text), QUESTION_TEXT_COPY_CATEGORIES);
    case 'externalPaste':
      return classifyByLength(countCharacters(operation.text), EXTERNAL_PASTE_CATEGORIES);
    default:
      return undefined;
  }
};

/** 抑止した操作を内訳へ反映した新しい内訳を返す。区分なしの操作の場合は元の内訳をそのまま返す。 */
export const recordBlockedOperation = (
  breakdown: CopyPasteBreakdown,
  operation: BlockedOperation,
): CopyPasteBreakdown => {
  const category = classifyBlockedOperation(operation);
  return category === undefined ? breakdown : incrementCopyPasteBreakdown(breakdown, category);
};
