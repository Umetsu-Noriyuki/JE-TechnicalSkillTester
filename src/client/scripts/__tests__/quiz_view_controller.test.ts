// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AnswerDetail } from '../../../shared/types/answer_detail';
import type { DescriptiveScoringResult } from '../../../shared/types/descriptive_scoring';
import type { CategoryScore } from '../../../shared/types/scoring_result';
import type { QuizQuestion } from '../../../shared/types/quiz_question';
import {
  collectAnswers,
  formatRecordedAt,
  isPermissionDeniedError,
  jumpToFirstUnanswered,
  pollDescriptiveScoring,
  populateScoreCmyk,
  renderCategoryScoreTable,
  renderDescriptiveScoringResult,
  renderNavGrid,
  renderQuizQuestions,
  showTimeoutState,
  updateNavGridAnsweredState,
  updateProgress,
  updateSubmitButtonLabel,
  updateTimerDisplay,
  validateExamineeInput,
} from '../quiz_view_controller';

describe('validateExamineeInput', () => {
  test('氏名が空の場合はエラーを返す', () => {
    const result = validateExamineeInput({ name: '', employeeNumber: null, department: null }, 'applicant');
    expect(result).toBe('氏名を入力してください');
  });

  test('入社希望者は氏名のみで検証を通過する', () => {
    const result = validateExamineeInput({ name: '山田太郎', employeeNumber: null, department: null }, 'applicant');
    expect(result).toBeNull();
  });

  test('社員区分で社員番号が空の場合はエラーを返す', () => {
    const result = validateExamineeInput(
      { name: '山田太郎', employeeNumber: '', department: '開発部' },
      'newhire',
    );
    expect(result).toBe('社員番号を入力してください');
  });

  test('社員区分で所属が空の場合はエラーを返す', () => {
    const result = validateExamineeInput(
      { name: '山田太郎', employeeNumber: 'A123456', department: '' },
      'junior',
    );
    expect(result).toBe('所属を選択してください');
  });

  test('社員区分で全項目入力済みの場合は検証を通過する', () => {
    const result = validateExamineeInput(
      { name: '山田太郎', employeeNumber: 'A123456', department: '開発部' },
      'newhire',
    );
    expect(result).toBeNull();
  });
});

const choiceQuestion: QuizQuestion = {
  id: 'q-choice',
  format: 'choice',
  text: '選択式の問題文',
  choices: [
    { choiceNumber: 1, text: 'A' },
    { choiceNumber: 2, text: 'B' },
  ],
};

const textQuestion: QuizQuestion = {
  id: 'q-text',
  format: 'text',
  text: '記述式の問題文',
};

describe('renderQuizQuestions', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
  });

  test('選択式・記述式それぞれの問題を描画する', () => {
    renderQuizQuestions(container, [choiceQuestion, textQuestion], vi.fn());

    const questionEls = container.querySelectorAll('.quiz-question');
    expect(questionEls).toHaveLength(2);
    expect(questionEls[0]?.querySelector('.quiz-question-number')?.textContent).toBe('Q1');
    expect(questionEls[0]?.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    expect(questionEls[1]?.querySelector('textarea')).not.toBeNull();
  });

  test('選択肢を選ぶとonAnswerがquestionIdとともに呼ばれる', () => {
    const onAnswer = vi.fn();
    renderQuizQuestions(container, [choiceQuestion], onAnswer);

    const radio = container.querySelector('input[type="radio"]');
    expect(radio).not.toBeNull();
    radio?.dispatchEvent(new Event('change', { bubbles: true }));

    expect(onAnswer).toHaveBeenCalledWith('q-choice');
  });

  test('記述式に文字を入力するとonAnswerが呼ばれ、空欄に戻しても呼ばれない', () => {
    const onAnswer = vi.fn();
    renderQuizQuestions(container, [textQuestion], onAnswer);

    const textarea = container.querySelector('textarea');
    expect(textarea).not.toBeNull();
    if (textarea === null) throw new Error('textarea not found');

    textarea.value = '回答内容';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onAnswer).toHaveBeenCalledTimes(1);

    onAnswer.mockClear();
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  test('再描画時に前回の内容をクリアする', () => {
    renderQuizQuestions(container, [choiceQuestion], vi.fn());
    renderQuizQuestions(container, [textQuestion], vi.fn());

    expect(container.querySelectorAll('.quiz-question')).toHaveLength(1);
  });

  test('【正常系】各設問に禁止操作時の案内文を非表示状態で配置する', () => {
    renderQuizQuestions(container, [choiceQuestion, textQuestion], vi.fn());

    const notices = container.querySelectorAll<HTMLElement>('.quiz-guard-message');
    expect(notices).toHaveLength(2);
    notices.forEach((notice) => expect(notice.style.display).toBe('none'));
  });

  test('【禁止操作】記述式の入力欄へのペーストを抑止し、案内文を表示してonBlockedOperationを呼ぶ', () => {
    const onBlockedOperation = vi.fn();
    renderQuizQuestions(container, [textQuestion], vi.fn(), onBlockedOperation);

    const textarea = container.querySelector('textarea');
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    textarea?.dispatchEvent(pasteEvent);

    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(onBlockedOperation).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLElement>('.quiz-guard-message')?.style.display).toBe('');
  });

  test('【禁止操作】問題文のコピーを抑止し、onBlockedOperationを呼ぶ（選択式も対象）', () => {
    const onBlockedOperation = vi.fn();
    renderQuizQuestions(container, [choiceQuestion], vi.fn(), onBlockedOperation);

    const copyEvent = new Event('copy', { bubbles: true, cancelable: true });
    container.querySelector('p')?.dispatchEvent(copyEvent);

    expect(copyEvent.defaultPrevented).toBe(true);
    expect(onBlockedOperation).toHaveBeenCalledTimes(1);
  });

  test('【禁止操作】問題文を選択してコピーすると、選択した問題文をquestionTextCopyとして通知する', () => {
    document.body.appendChild(container);
    const onBlockedOperation = vi.fn();
    renderQuizQuestions(container, [choiceQuestion], vi.fn(), onBlockedOperation);
    const questionTextEl = Array.from(container.querySelectorAll('p')).find(
      (el) => el.textContent === '選択式の問題文',
    );
    if (questionTextEl === undefined) throw new Error('question text not found');
    const range = document.createRange();
    range.selectNodeContents(questionTextEl);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    questionTextEl.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }));

    expect(onBlockedOperation).toHaveBeenCalledExactlyOnceWith({
      type: 'questionTextCopy',
      text: '選択式の問題文',
    });
    document.getSelection()?.removeAllRanges();
    container.remove();
  });

  test('【禁止操作】記述式の入力欄へのペーストは、貼り付けようとした文字列をexternalPasteとして通知する', () => {
    const onBlockedOperation = vi.fn();
    renderQuizQuestions(container, [textQuestion], vi.fn(), onBlockedOperation);
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', { value: { getData: () => '外部の回答' } });

    container.querySelector('textarea')?.dispatchEvent(pasteEvent);

    expect(onBlockedOperation).toHaveBeenCalledExactlyOnceWith({
      type: 'externalPaste',
      text: '外部の回答',
    });
  });

  test('【正常系】onBlockedOperationを省略しても禁止操作は抑止される', () => {
    renderQuizQuestions(container, [textQuestion], vi.fn());

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    container.querySelector('textarea')?.dispatchEvent(pasteEvent);

    expect(pasteEvent.defaultPrevented).toBe(true);
  });
});

describe('updateProgress', () => {
  test('回答済み数・進捗バー幅・未回答数を更新する', () => {
    const elements = {
      answeredCount: document.createElement('span'),
      progressBarFill: document.createElement('div'),
      unansweredCount: document.createElement('span'),
    };

    updateProgress(elements, 6, 30);

    expect(elements.answeredCount.textContent).toBe('6');
    expect(elements.progressBarFill.style.width).toBe('20%');
    expect(elements.unansweredCount.textContent).toBe('24問');
  });

  test('総数が0の場合でもゼロ除算にならない', () => {
    const elements = {
      answeredCount: document.createElement('span'),
      progressBarFill: document.createElement('div'),
      unansweredCount: document.createElement('span'),
    };

    updateProgress(elements, 0, 0);

    expect(elements.progressBarFill.style.width).toBe('0%');
  });
});

describe('renderNavGrid / updateNavGridAnsweredState', () => {
  test('問題数分のボタンを描画し、クリックでonNavigateが呼ばれる（キーボード操作対応のためbutton要素とする）', () => {
    const container = document.createElement('div');
    const onNavigate = vi.fn();

    renderNavGrid(container, ['q1', 'q2', 'q3'], onNavigate);

    const cells = container.querySelectorAll('.quiz-nav-cell');
    expect(cells).toHaveLength(3);
    expect(cells[1]?.tagName).toBe('BUTTON');
    expect(cells[1]?.textContent).toBe('2');

    cells[1]?.dispatchEvent(new Event('click', { bubbles: true }));
    expect(onNavigate).toHaveBeenCalledWith('q2');
  });

  test('回答済みIDに応じてis-answeredクラスが付け外しされる', () => {
    const container = document.createElement('div');
    renderNavGrid(container, ['q1', 'q2'], vi.fn());

    updateNavGridAnsweredState(container, new Set(['q1']));

    const cells = container.querySelectorAll('.quiz-nav-cell');
    expect(cells[0]?.classList.contains('is-answered')).toBe(true);
    expect(cells[1]?.classList.contains('is-answered')).toBe(false);
  });
});

describe('updateTimerDisplay', () => {
  test('経過時間をmm:ss形式で表示する', () => {
    const elapsedTime = document.createElement('span');

    updateTimerDisplay({ elapsedTime }, 754);

    expect(elapsedTime.textContent).toBe('12:34');
    expect(elapsedTime.classList.contains('is-warning')).toBe(false);
  });

  test('残り5分以下になると警告クラスが付く', () => {
    const elapsedTime = document.createElement('span');

    updateTimerDisplay({ elapsedTime }, 1500);

    expect(elapsedTime.classList.contains('is-warning')).toBe(true);
  });
});

describe('showTimeoutState', () => {
  test('バナーを表示し、設問内の入力欄・問題一覧・未回答へ移動ボタンを全て操作不可にする（9-3章：採点ボタン以外は不可）', () => {
    const timeoutBanner = document.createElement('div');
    timeoutBanner.style.display = 'none';

    const questionsContainer = document.createElement('div');
    questionsContainer.innerHTML = '<input type="radio" /><textarea></textarea>';

    const navGrid = document.createElement('div');
    renderNavGrid(navGrid, ['q1', 'q2'], vi.fn());

    const jumpUnansweredButton = document.createElement('button');

    showTimeoutState({ timeoutBanner, questionsContainer, navGrid, jumpUnansweredButton });

    expect(timeoutBanner.style.display).toBe('');
    expect(questionsContainer.querySelector('input')?.hasAttribute('disabled')).toBe(true);
    expect(questionsContainer.querySelector('textarea')?.hasAttribute('disabled')).toBe(true);
    expect(navGrid.querySelectorAll('button:disabled')).toHaveLength(2);
    expect(jumpUnansweredButton.disabled).toBe(true);
  });
});

describe('jumpToFirstUnanswered', () => {
  let container: HTMLDivElement;
  let alertSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    container = document.createElement('div');
    alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  });

  test('最初に見つかった未回答の設問へスクロールする', () => {
    renderQuizQuestions(container, [choiceQuestion, textQuestion], vi.fn());
    const scrollSpy = vi.fn();
    const targetEl = container.querySelector('[data-question-id="q-text"]');
    if (targetEl === null) throw new Error('target not found');
    (targetEl as HTMLElement).scrollIntoView = scrollSpy;

    jumpToFirstUnanswered(container, new Set(['q-choice']));

    expect(scrollSpy).toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  test('未回答の設問がない場合は通知する', () => {
    renderQuizQuestions(container, [choiceQuestion], vi.fn());

    jumpToFirstUnanswered(container, new Set(['q-choice']));

    expect(alertSpy).toHaveBeenCalledWith('未回答の問題はありません。');
  });
});

describe('collectAnswers', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
  });

  test('選択式で選択済みの場合、選択した選択肢番号を収集する', () => {
    renderQuizQuestions(container, [choiceQuestion], vi.fn());
    const radios = container.querySelectorAll('input[type="radio"]');
    (radios[1] as HTMLInputElement).checked = true;

    const answers = collectAnswers(container);

    expect(answers).toEqual([{ questionId: 'q-choice', selectedChoiceNumber: 2 }]);
  });

  test('選択式で未回答の場合、questionIdのみのエントリになる', () => {
    renderQuizQuestions(container, [choiceQuestion], vi.fn());

    const answers = collectAnswers(container);

    expect(answers).toEqual([{ questionId: 'q-choice' }]);
  });

  test('記述式は入力内容をdescriptiveAnswerとして収集する（空でも収集する）', () => {
    renderQuizQuestions(container, [textQuestion], vi.fn());
    const textarea = container.querySelector('textarea');
    if (textarea === null) throw new Error('textarea not found');
    textarea.value = '回答内容';

    const answers = collectAnswers(container);

    expect(answers).toEqual([{ questionId: 'q-text', descriptiveAnswer: '回答内容' }]);
  });
});

describe('populateScoreCmyk', () => {
  test('paper・plate全ての子要素へ同じスコアを反映する', () => {
    const container = document.createElement('div');
    container.innerHTML = '<span class="paper">0</span><span class="plate">0</span><span class="plate">0</span>';

    populateScoreCmyk(container, 72);

    expect(Array.from(container.children).map((el) => el.textContent)).toEqual(['72', '72', '72']);
  });
});

describe('renderCategoryScoreTable', () => {
  test('区分ごとの正解率行を描画する', () => {
    const tableBody = document.createElement('tbody');
    const categoryScores: CategoryScore[] = [
      { categoryName: 'コーディング', questionCount: 4, totalScore: 300, correctRate: 75, descriptiveSubmittedCount: 2 },
    ];

    renderCategoryScoreTable(tableBody, categoryScores);

    const cells = tableBody.querySelectorAll('td');
    expect(cells[0]?.textContent).toBe('コーディング');
    expect(cells[1]?.textContent).toBe('300');
    expect(cells[2]?.textContent).toBe('75%');
    expect(cells[3]?.textContent).toBe('2');
  });
});

describe('updateSubmitButtonLabel', () => {
  test('入社希望者の場合は「回答終了」と表示する', () => {
    const submitButton = document.createElement('button');
    const submitLabel = document.createElement('span');

    updateSubmitButtonLabel({ submitButton, submitLabel }, 'applicant');

    expect(submitButton.textContent).toBe('回答終了');
    expect(submitLabel.textContent).toBe('「回答終了」');
  });

  test('社員区分の場合は「採点」と表示する', () => {
    const submitButton = document.createElement('button');
    const submitLabel = document.createElement('span');

    updateSubmitButtonLabel({ submitButton, submitLabel }, 'newhire');

    expect(submitButton.textContent).toBe('採点');
  });
});

describe('formatRecordedAt', () => {
  test('日時を yyyy/mm/dd hh:mm 形式で整形する', () => {
    const date = new Date(2026, 3, 10, 14, 32);

    expect(formatRecordedAt(date)).toBe('2026/04/10 14:32');
  });
});

describe('isPermissionDeniedError', () => {
  test('通常のErrorインスタンスでmessageが一致する場合はtrue', () => {
    expect(isPermissionDeniedError(new Error('PERMISSION_DENIED'))).toBe(true);
  });

  test('google.script.run経由で渡される、ページのErrorとプロトタイプが異なる（instanceof Errorがfalseになる）オブジェクトでもtrueと判定する', () => {
    // GASのサンドボックス化されたiframe（別JSレルム）から渡されるエラーは、
    // このページの Error.prototype を継承しないプレーンオブジェクトとして届くことがある。
    const crossRealmError: unknown = Object.create(null, {
      message: { value: 'PERMISSION_DENIED', enumerable: true },
      name: { value: 'Error', enumerable: true },
    });

    expect(crossRealmError instanceof Error).toBe(false);
    expect(isPermissionDeniedError(crossRealmError)).toBe(true);
  });

  test('messageにPERMISSION_DENIEDを含んでいれば前後に文字があってもtrue', () => {
    expect(isPermissionDeniedError({ message: 'Exception: PERMISSION_DENIED' })).toBe(true);
  });

  test('無関係なエラーの場合はfalse', () => {
    expect(isPermissionDeniedError(new Error('シート「問題マスタ」が見つかりません'))).toBe(false);
  });

  test('message文字列を持たない値の場合はfalse', () => {
    expect(isPermissionDeniedError(null)).toBe(false);
    expect(isPermissionDeniedError(undefined)).toBe(false);
    expect(isPermissionDeniedError('PERMISSION_DENIED')).toBe(false);
    expect(isPermissionDeniedError({})).toBe(false);
  });
});

const buildDescriptiveScoringElements = () => ({
  scoreCmyk: (() => {
    const el = document.createElement('div');
    el.innerHTML = '<span class="paper">0</span><span class="plate">0</span>';
    return el;
  })(),
  choiceSummary: document.createElement('p'),
  categoryTableBody: document.createElement('tbody'),
  categoryProvisionalNotice: document.createElement('p'),
  descriptiveSection: document.createElement('div'),
  descriptiveWaitMessage: document.createElement('div'),
  descriptiveError: document.createElement('p'),
  descriptiveItems: document.createElement('div'),
});

const buildTextAnswerDetail = (overrides: Partial<AnswerDetail> = {}): AnswerDetail => ({
  questionId: 'q2',
  category: 'SQL',
  subCategory: '集計',
  format: 'text',
  questionText: 'SQL文を書きなさい',
  answerContent: '回答内容',
  score: 70,
  modelAnswer: '模範回答',
  feedback: 'やや不足',
  ...overrides,
});

describe('renderDescriptiveScoringResult', () => {
  test('記述式1問ごとに問題文・入力回答・スコア・参考回答・フィードバックを表示し、採点中表示を隠す', () => {
    const elements = buildDescriptiveScoringElements();
    const result: DescriptiveScoringResult = {
      answerDetails: [buildTextAnswerDetail()],
      scoringResult: { overallCorrectRate: 85, questionCount: 2, totalScore: 170, categoryScores: [] },
    };

    renderDescriptiveScoringResult(elements, result);

    expect(elements.descriptiveWaitMessage.style.display).toBe('none');
    expect(elements.categoryProvisionalNotice.style.display).toBe('none');
    const cardText = elements.descriptiveItems.textContent ?? '';
    expect(cardText).toContain('SQL文を書きなさい');
    expect(cardText).toContain('回答内容');
    expect(cardText).toContain('70点');
    expect(cardText).toContain('模範回答');
    expect(cardText).toContain('やや不足');
  });

  test('最終的な総合正解率・分野別正解率を反映する', () => {
    const elements = buildDescriptiveScoringElements();
    const result: DescriptiveScoringResult = {
      answerDetails: [buildTextAnswerDetail()],
      scoringResult: {
        overallCorrectRate: 85,
        questionCount: 2,
        totalScore: 170,
        categoryScores: [{ categoryName: 'SQL', questionCount: 1, totalScore: 70, correctRate: 70, descriptiveSubmittedCount: 1 }],
      },
    };

    renderDescriptiveScoringResult(elements, result);

    expect(Array.from(elements.scoreCmyk.children).map((el) => el.textContent)).toEqual(['85', '85']);
    expect(elements.choiceSummary.textContent).toContain('170点');
    expect(elements.categoryTableBody.querySelectorAll('td')[0]?.textContent).toBe('SQL');
  });
});

describe('pollDescriptiveScoring', () => {
  const buildDeps = (overrides: Partial<Parameters<typeof pollDescriptiveScoring>[2]> = {}) => ({
    fetchStatus: vi.fn(),
    fetchResult: vi.fn(),
    sleep: vi.fn().mockResolvedValue(undefined),
    pollIntervalMilliseconds: 10000,
    ...overrides,
  });

  test('pendingの間は待機を挟みつつ再確認し、completedになったら最終結果を取得して描画する', async () => {
    const elements = buildDescriptiveScoringElements();
    const result: DescriptiveScoringResult = {
      answerDetails: [buildTextAnswerDetail()],
      scoringResult: { overallCorrectRate: 85, questionCount: 2, totalScore: 170, categoryScores: [] },
    };
    const deps = buildDeps({
      fetchStatus: vi.fn().mockResolvedValueOnce('pending').mockResolvedValueOnce('completed'),
      fetchResult: vi.fn().mockResolvedValue(result),
    });

    await pollDescriptiveScoring(5, elements, deps);

    expect(deps.fetchStatus).toHaveBeenCalledTimes(2);
    expect(deps.sleep).toHaveBeenCalledWith(10000);
    expect(deps.fetchResult).toHaveBeenCalledWith(5);
    expect(elements.descriptiveWaitMessage.style.display).toBe('none');
  });

  test('状況確認が失敗しても静かに再試行を続け、エラー表示はしない', async () => {
    const elements = buildDescriptiveScoringElements();
    const result: DescriptiveScoringResult = {
      answerDetails: [],
      scoringResult: { overallCorrectRate: 0, questionCount: 0, totalScore: 0, categoryScores: [] },
    };
    const deps = buildDeps({
      fetchStatus: vi.fn().mockRejectedValueOnce(new Error('network error')).mockResolvedValueOnce('completed'),
      fetchResult: vi.fn().mockResolvedValue(result),
    });

    await pollDescriptiveScoring(5, elements, deps);

    expect(deps.fetchStatus).toHaveBeenCalledTimes(2);
    expect(deps.fetchResult).toHaveBeenCalled();
    expect(elements.descriptiveError.style.display).not.toBe('none');
  });

  test('最終結果の取得に失敗した場合はエラー表示する', async () => {
    const elements = buildDescriptiveScoringElements();
    const deps = buildDeps({
      fetchStatus: vi.fn().mockResolvedValue('completed'),
      fetchResult: vi.fn().mockRejectedValue(new Error('fetch error')),
    });

    await pollDescriptiveScoring(5, elements, deps);

    expect(elements.descriptiveError.style.display).toBe('');
  });
});
