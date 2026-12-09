import { describe, expect, test } from 'vitest';
import {
  COPY_PASTE_CATEGORIES,
  createEmptyCopyPasteBreakdown,
  incrementCopyPasteBreakdown,
  normalizeCopyPasteBreakdown,
} from '../copy_paste_breakdown';

describe('createEmptyCopyPasteBreakdown', () => {
  test('【正常系】全6区分が0回の内訳を、区分の定義順で作成する', () => {
    const breakdown = createEmptyCopyPasteBreakdown();

    expect(Object.keys(breakdown)).toEqual([...COPY_PASTE_CATEGORIES]);
    expect(Object.values(breakdown)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('incrementCopyPasteBreakdown', () => {
  test('【正常系】指定した区分だけを1増やした新しい内訳を返し、元の内訳は変更しない', () => {
    const before = createEmptyCopyPasteBreakdown();

    const after = incrementCopyPasteBreakdown(before, '問題文30文字以上コピー');

    expect(after['問題文30文字以上コピー']).toBe(1);
    expect(after['問題文10文字未満コピー']).toBe(0);
    expect(before['問題文30文字以上コピー']).toBe(0);
  });
});

describe('normalizeCopyPasteBreakdown', () => {
  test('【正常系】正しい内訳はそのままの値で返す', () => {
    const input = {
      問題文10文字未満コピー: 1,
      問題文10文字以上30文字未満コピー: 2,
      問題文30文字以上コピー: 3,
      外部から10文字未満ペースト: 4,
      外部から10文字以上30文字未満ペースト: 5,
      外部から30文字以上ペースト: 6,
    };

    expect(normalizeCopyPasteBreakdown(input)).toEqual(input);
  });

  test('【分岐】キーの順序が異なっていても区分の定義順に並べ替える', () => {
    const result = normalizeCopyPasteBreakdown({
      外部から30文字以上ペースト: 1,
      問題文10文字未満コピー: 2,
    });

    expect(Object.keys(result)).toEqual([...COPY_PASTE_CATEGORIES]);
  });

  test('【分岐】欠けている区分は0とする', () => {
    const result = normalizeCopyPasteBreakdown({ 問題文10文字未満コピー: 2 });

    expect(result['問題文10文字未満コピー']).toBe(2);
    expect(result['外部から30文字以上ペースト']).toBe(0);
  });

  test('【分岐】未知のキーは取り除く', () => {
    const result = normalizeCopyPasteBreakdown({ 問題文10文字未満コピー: 1, 不明な区分: 99 });

    expect(Object.keys(result)).toEqual([...COPY_PASTE_CATEGORIES]);
  });

  test.each([
    ['負の数', -1],
    ['小数', 1.5],
    ['文字列', '3'],
    ['NaN', Number.NaN],
    ['null', null],
  ])('【異常系】区分の値が%sの場合はその区分を0とする', (_label, value) => {
    expect(
      normalizeCopyPasteBreakdown({ 問題文10文字未満コピー: value })['問題文10文字未満コピー'],
    ).toBe(0);
  });

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['数値', 3],
    ['文字列', '{}'],
    ['配列', [1, 2, 3]],
  ])('【異常系】オブジェクトでない値（%s）は全区分0とする', (_label, value) => {
    expect(normalizeCopyPasteBreakdown(value)).toEqual(createEmptyCopyPasteBreakdown());
  });
});
