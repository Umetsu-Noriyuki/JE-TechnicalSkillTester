import type { AnswerPayload, QuestionAnswer } from '../../shared/types/answer_payload';
import { PERMISSION_DENIED_ERROR_MESSAGE } from '../../shared/constants';
import type { DescriptiveScoringPollStatus, DescriptiveScoringResult } from '../../shared/types/descriptive_scoring';
import { isExamineeRole, type ExamineeRole } from '../../shared/types/examinee_role';
import type { QuizQuestion } from '../../shared/types/quiz_question';
import { createEmptyCopyPasteBreakdown, type CopyPasteBreakdown } from '../../shared/types/copy_paste_breakdown';
import type { CategoryScore } from '../../shared/types/scoring_result';
import type { SubmitResultResponse } from '../../shared/types/submit_result_response';
import {
  fetchDescriptiveScoringResult,
  fetchDescriptiveScoringStatus,
  fetchQuizQuestions,
  startDescriptiveScoring,
  submitExamResult,
} from './api_client';
import { renderAnswerDetailList } from './answer_detail_view';
import { createEl, getRequiredElement } from './dom_helpers';
import { recordBlockedOperation } from './copy_paste_classifier';
import {
  applyCopyGuard,
  applyTextInputGuard,
  createBlockedOperationNotice,
  type BlockedOperation,
} from './text_input_guard';
import { createExamTimer, formatDurationJapanese, formatElapsedTime, isRemainingTimeWarning } from './timer';

/** 記述式バックグラウンド採点のポーリング間隔（ミリ秒）。 */
const DESCRIPTIVE_SCORING_POLL_INTERVAL_MILLISECONDS = 10000;

export interface ExamineeInputValues {
  name: string;
  employeeNumber: string | null;
  department: string | null;
}

/**
 * 開始画面の入力チェック（6-2章）。社員番号・所属は入社希望者以外で必須。
 * エラーがなければ null を返す。
 */
export const validateExamineeInput = (values: ExamineeInputValues, role: ExamineeRole): string | null => {
  if (values.name.trim() === '') {
    return '氏名を入力してください';
  }
  if (role !== 'applicant' && (values.employeeNumber === null || values.employeeNumber.trim() === '')) {
    return '社員番号を入力してください';
  }
  if (role !== 'applicant' && (values.department === null || values.department.trim() === '')) {
    return '所属を選択してください';
  }
  return null;
};


const buildChoiceQuestionBody = (question: QuizQuestion, onAnswer: (questionId: string) => void): HTMLElement => {
  const choicesEl = createEl('div');
  choicesEl.style.display = 'flex';
  choicesEl.style.flexDirection = 'column';
  choicesEl.style.gap = '12px';

  for (const choice of question.choices ?? []) {
    const label = createEl('label', { className: 'radio' });
    const input = createEl('input');
    input.type = 'radio';
    input.name = `question-${question.id}`;
    input.value = String(choice.choiceNumber);
    input.addEventListener('change', () => onAnswer(question.id));

    const dot = createEl('span', { className: 'dot' });
    const text = createEl('span', { text: choice.text });

    label.append(input, dot, text);
    choicesEl.appendChild(label);
  }

  return choicesEl;
};

const buildTextQuestionBody = (
  question: QuizQuestion,
  onAnswer: (questionId: string) => void,
  onBlocked: (operation: BlockedOperation) => void,
): HTMLElement => {
  const textarea = createEl('textarea', { className: 'input' });
  textarea.style.minHeight = '120px';
  textarea.addEventListener('input', () => {
    if (textarea.value.trim() !== '') {
      onAnswer(question.id);
    }
  });
  applyTextInputGuard(textarea, onBlocked);
  return textarea;
};

/**
 * 受験画面に全問題を描画する（5章, 9章）。区分・小区分は表示しない（7-4章）。
 * 各設問にはカンニング防止の操作抑止を設定し（9-5章）、禁止操作が行われた設問に案内文を表示したうえで
 * onBlockedOperation を呼ぶ（禁止操作回数・コピー・ペースト内訳の集計用）。
 */
export const renderQuizQuestions = (
  container: HTMLElement,
  questions: readonly QuizQuestion[],
  onAnswer: (questionId: string) => void,
  onBlockedOperation: (operation: BlockedOperation) => void = () => undefined,
): void => {
  container.replaceChildren();

  questions.forEach((question, index) => {
    const wrapper = createEl('div', { className: 'quiz-question' });
    wrapper.dataset.questionId = question.id;

    const numberEl = createEl('div', { className: 'quiz-question-number', text: `Q${index + 1}` });

    const notice = createBlockedOperationNotice();
    const handleBlocked = (operation: BlockedOperation): void => {
      notice.show();
      onBlockedOperation(operation);
    };

    const bodyEl = createEl('div', { className: 'quiz-question-body' });
    const tag = createEl('span', {
      className: question.format === 'choice' ? 'tag tag-neutral' : 'tag tag-accent',
      text: question.format === 'choice' ? '選択式' : '記述式',
    });
    const textEl = createEl('p', { text: question.text });
    const answerBody =
      question.format === 'choice'
        ? buildChoiceQuestionBody(question, onAnswer)
        : buildTextQuestionBody(question, onAnswer, handleBlocked);

    bodyEl.append(tag, textEl, answerBody, notice.element);
    wrapper.append(numberEl, bodyEl);
    applyCopyGuard(wrapper, textEl, handleBlocked);
    container.appendChild(wrapper);
  });
};

/**
 * 受験画面のDOMから、各設問の現在の回答内容を収集する（10-1章：submitResultへ送信するデータ）。
 * 未回答の設問も questionId のみのエントリとして含める（出題数を正しく伝えるため）。
 */
export const collectAnswers = (questionsContainer: HTMLElement): QuestionAnswer[] => {
  const answers: QuestionAnswer[] = [];

  for (const questionEl of Array.from(questionsContainer.querySelectorAll('.quiz-question'))) {
    if (!(questionEl instanceof HTMLElement)) {
      continue;
    }
    const questionId = questionEl.dataset.questionId;
    if (questionId === undefined) {
      continue;
    }

    const checkedRadio = questionEl.querySelector('input[type="radio"]:checked');
    if (checkedRadio instanceof HTMLInputElement) {
      answers.push({ questionId, selectedChoiceNumber: Number(checkedRadio.value) });
      continue;
    }

    const textarea = questionEl.querySelector('textarea');
    if (textarea instanceof HTMLTextAreaElement) {
      answers.push({ questionId, descriptiveAnswer: textarea.value });
      continue;
    }

    answers.push({ questionId });
  }

  return answers;
};

interface ProgressElements {
  answeredCount: HTMLElement;
  progressBarFill: HTMLElement;
  unansweredCount: HTMLElement;
}

/** 経過状況表示（回答済み数・進捗バー・未回答数）を更新する（5章）。 */
export const updateProgress = (elements: ProgressElements, answeredCount: number, totalCount: number): void => {
  elements.answeredCount.textContent = String(answeredCount);
  const percentage = totalCount === 0 ? 0 : Math.round((answeredCount / totalCount) * 100);
  elements.progressBarFill.style.width = `${percentage}%`;
  elements.unansweredCount.textContent = `${totalCount - answeredCount}問`;
};

/**
 * 問題一覧（サイドバーのナビグリッド）を描画する。クリック・キーボード操作（Enter/Space）で
 * 該当問題へスクロールする（12章：ボタン等はキーボード操作でも押下できること）。
 */
export const renderNavGrid = (
  container: HTMLElement,
  questionIds: readonly string[],
  onNavigate: (questionId: string) => void,
): void => {
  container.replaceChildren();

  questionIds.forEach((questionId, index) => {
    const cell = createEl('button', { className: 'quiz-nav-cell', text: String(index + 1) });
    cell.type = 'button';
    cell.dataset.questionId = questionId;
    cell.addEventListener('click', () => onNavigate(questionId));
    container.appendChild(cell);
  });
};

/** ナビグリッドの回答済み表示を、現在の回答済みID集合に合わせて更新する。 */
export const updateNavGridAnsweredState = (container: HTMLElement, answeredQuestionIds: ReadonlySet<string>): void => {
  for (const cell of Array.from(container.children)) {
    if (!(cell instanceof HTMLElement)) {
      continue;
    }
    const questionId = cell.dataset.questionId;
    cell.classList.toggle('is-answered', questionId !== undefined && answeredQuestionIds.has(questionId));
  }
};

/** 経過時間表示を更新する（9-2章：残り5分を切ったら警告色にする）。 */
export const updateTimerDisplay = (elements: { elapsedTime: HTMLElement }, elapsedSeconds: number): void => {
  elements.elapsedTime.textContent = formatElapsedTime(elapsedSeconds);
  elements.elapsedTime.classList.toggle('is-warning', isRemainingTimeWarning(elapsedSeconds));
};

interface QuizControlElements {
  questionsContainer: HTMLElement;
  navGrid: HTMLElement;
  jumpUnansweredButton: HTMLButtonElement;
}

/**
 * 全設問の入力欄・問題間の移動操作を無効化する（9-3章：「採点」／「回答終了」ボタン
 * 以外はクリックできない状態にする）。入力済みの内容はdisabled化しても保持される。
 */
const disableQuizControls = (elements: QuizControlElements): void => {
  elements.questionsContainer.querySelectorAll('input, textarea').forEach((el) => {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.disabled = true;
    }
  });
  elements.navGrid.querySelectorAll('button').forEach((el) => {
    if (el instanceof HTMLButtonElement) {
      el.disabled = true;
    }
  });
  elements.jumpUnansweredButton.disabled = true;
};

/**
 * 制限時間到達時の画面状態にする（9-3章）：バナー表示、全設問の入力欄・移動操作を無効化する。
 */
export const showTimeoutState = (elements: { timeoutBanner: HTMLElement } & QuizControlElements): void => {
  elements.timeoutBanner.style.display = '';
  disableQuizControls(elements);
};

/**
 * 問題一覧のうち、最初に見つかった未回答の設問へスクロールする。
 * 未回答の設問がない場合はその旨を通知する。
 */
export const jumpToFirstUnanswered = (
  questionsContainer: HTMLElement,
  answeredQuestionIds: ReadonlySet<string>,
): void => {
  const target = Array.from(questionsContainer.querySelectorAll('.quiz-question')).find(
    (el): el is HTMLElement => el instanceof HTMLElement && !answeredQuestionIds.has(el.dataset.questionId ?? ''),
  );
  if (target === undefined) {
    window.alert('未回答の問題はありません。');
    return;
  }
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

const SUBMIT_BUTTON_LABEL: Record<ExamineeRole, string> = {
  applicant: '回答終了',
  newhire: '採点',
  junior: '採点',
};

/** 「採点」／「回答終了」ボタンと案内文言を、受験者区分に応じた表示に切り替える（4-2章）。 */
export const updateSubmitButtonLabel = (
  elements: { submitButton: HTMLButtonElement; submitLabel: HTMLElement },
  role: ExamineeRole,
): void => {
  const label = SUBMIT_BUTTON_LABEL[role];
  elements.submitButton.textContent = label;
  elements.submitLabel.textContent = `「${label}」`;
};

/** 総合正解率の見出し数字（CMYK風の版ズレ演出）を更新する。paper + 3枚のplate全てへ反映する。 */
export const populateScoreCmyk = (container: HTMLElement, score: number): void => {
  for (const child of Array.from(container.children)) {
    child.textContent = String(score);
  }
};

/** 分野別正解率テーブル（結果画面）を描画する（10-4章）。 */
export const renderCategoryScoreTable = (tableBody: HTMLElement, categoryScores: readonly CategoryScore[]): void => {
  tableBody.replaceChildren();

  for (const score of categoryScores) {
    const row = createEl('tr');
    row.append(
      createEl('td', { text: score.categoryName }),
      createEl('td', { text: String(score.totalScore) }),
      createEl('td', { text: `${score.correctRate}%` }),
      createEl('td', { text: String(score.descriptiveSubmittedCount) }),
    );
    tableBody.appendChild(row);
  }
};

/** 日時を「2026/04/10 14:32」形式で整形する。 */
export const formatRecordedAt = (date: Date): string => {
  const pad2 = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

interface QuizScreenElements {
  screen: HTMLElement;
  elapsedTime: HTMLElement;
  answeredCount: HTMLElement;
  progressBarFill: HTMLElement;
  unansweredCount: HTMLElement;
  questionsContainer: HTMLElement;
  navGrid: HTMLElement;
  timeoutBanner: HTMLElement;
  submitButton: HTMLButtonElement;
  submitLabel: HTMLElement;
  jumpUnansweredButton: HTMLButtonElement;
}

const getQuizScreenElements = (): QuizScreenElements => ({
  screen: getRequiredElement('quiz-screen'),
  elapsedTime: getRequiredElement('quiz-elapsed-time'),
  answeredCount: getRequiredElement('quiz-answered-count'),
  progressBarFill: getRequiredElement('quiz-progress-bar-fill'),
  unansweredCount: getRequiredElement('quiz-unanswered-count'),
  questionsContainer: getRequiredElement('quiz-questions'),
  navGrid: getRequiredElement('quiz-nav-grid'),
  timeoutBanner: getRequiredElement('quiz-timeout-banner'),
  submitButton: getRequiredElement<HTMLButtonElement>('quiz-submit-button'),
  submitLabel: getRequiredElement('quiz-submit-label'),
  jumpUnansweredButton: getRequiredElement<HTMLButtonElement>('quiz-jump-unanswered-button'),
});

interface ResultScreenElements {
  screen: HTMLElement;
  examineeName: HTMLElement;
  examineeDetail: HTMLElement;
  duration: HTMLElement;
  recordedAt: HTMLElement;
  scoreCmyk: HTMLElement;
  choiceSummary: HTMLElement;
  categoryTableBody: HTMLElement;
  categoryProvisionalNotice: HTMLElement;
  descriptiveSection: HTMLElement;
  descriptiveWaitMessage: HTMLElement;
  descriptiveError: HTMLElement;
  descriptiveItems: HTMLElement;
}

const getResultScreenElements = (): ResultScreenElements => ({
  screen: getRequiredElement('result-screen'),
  examineeName: getRequiredElement('result-examinee-name'),
  examineeDetail: getRequiredElement('result-examinee-detail'),
  duration: getRequiredElement('result-duration'),
  recordedAt: getRequiredElement('result-recorded-at'),
  scoreCmyk: getRequiredElement('result-score-cmyk'),
  choiceSummary: getRequiredElement('result-choice-summary'),
  categoryTableBody: getRequiredElement('result-category-table-body'),
  categoryProvisionalNotice: getRequiredElement('result-category-provisional-notice'),
  descriptiveSection: getRequiredElement('result-descriptive-section'),
  descriptiveWaitMessage: getRequiredElement('result-descriptive-wait-message'),
  descriptiveError: getRequiredElement('result-descriptive-error'),
  descriptiveItems: getRequiredElement('result-descriptive-items'),
});

/**
 * 記述式のバックグラウンド採点完了後、結果画面の「回答詳細」を描画する（10-1, 10-4章）。
 * 選択式・記述式すべての設問を、受験画面と同じ順序で表示し、採点中スピナー・案内文を非表示にする。
 * あわせて、選択式のみの暫定値だった総合正解率・分野別正解率を、記述式を含む最終値へ更新し、
 * 「選択式のみ暫定値」である旨の案内文（categoryProvisionalNotice）を非表示にする（10-3章）。
 */
export const renderDescriptiveScoringResult = (
  elements: Pick<
    ResultScreenElements,
    | 'scoreCmyk'
    | 'choiceSummary'
    | 'categoryTableBody'
    | 'categoryProvisionalNotice'
    | 'descriptiveWaitMessage'
    | 'descriptiveItems'
  >,
  result: DescriptiveScoringResult,
): void => {
  elements.categoryProvisionalNotice.style.display = 'none';
  elements.descriptiveWaitMessage.style.display = 'none';
  renderAnswerDetailList(elements.descriptiveItems, result.answerDetails);

  populateScoreCmyk(elements.scoreCmyk, result.scoringResult.overallCorrectRate);
  elements.choiceSummary.textContent = `全${result.scoringResult.questionCount}問の得点合計 ${result.scoringResult.totalScore}点（選択式は正誤、記述式はGemini採点結果を含む）`;
  renderCategoryScoreTable(elements.categoryTableBody, result.scoringResult.categoryScores);
};

export interface DescriptiveScoringPollDeps {
  fetchStatus: (resultId: number) => Promise<DescriptiveScoringPollStatus>;
  fetchResult: (resultId: number) => Promise<DescriptiveScoringResult>;
  sleep: (milliseconds: number) => Promise<void>;
  pollIntervalMilliseconds: number;
}

const defaultDescriptiveScoringPollDeps: DescriptiveScoringPollDeps = {
  fetchStatus: fetchDescriptiveScoringStatus,
  fetchResult: fetchDescriptiveScoringResult,
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  pollIntervalMilliseconds: DESCRIPTIVE_SCORING_POLL_INTERVAL_MILLISECONDS,
};

/**
 * 記述式バックグラウンド採点の完了を一定間隔でポーリングし、完了したら最終結果を1回だけ取得して描画する（10-1章）。
 * ポーリング自体が失敗した場合（通信エラー等）も、バックグラウンド採点処理自体はGAS側で継続しているため、
 * 静かに再試行を続ける（画面上にエラーを出さない）。最終結果の取得に失敗した場合のみエラー表示する。
 */
export const pollDescriptiveScoring = async (
  resultId: number,
  elements: Pick<
    ResultScreenElements,
    | 'scoreCmyk'
    | 'choiceSummary'
    | 'categoryTableBody'
    | 'categoryProvisionalNotice'
    | 'descriptiveWaitMessage'
    | 'descriptiveError'
    | 'descriptiveItems'
  >,
  deps: DescriptiveScoringPollDeps = defaultDescriptiveScoringPollDeps,
): Promise<void> => {
  for (;;) {
    let status: DescriptiveScoringPollStatus;
    try {
      status = await deps.fetchStatus(resultId);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('記述式採点状況の確認に失敗しました', error);
      await deps.sleep(deps.pollIntervalMilliseconds);
      continue;
    }
    if (status === 'completed') {
      break;
    }
    await deps.sleep(deps.pollIntervalMilliseconds);
  }

  try {
    const result = await deps.fetchResult(resultId);
    renderDescriptiveScoringResult(elements, result);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('記述式採点結果の取得に失敗しました', error);
    elements.descriptiveError.style.display = '';
  }
};

interface FinishScreenElements {
  screen: HTMLElement;
  examineeName: HTMLElement;
  duration: HTMLElement;
  recordedAt: HTMLElement;
}

const getFinishScreenElements = (): FinishScreenElements => ({
  screen: getRequiredElement('finish-screen'),
  examineeName: getRequiredElement('finish-examinee-name'),
  duration: getRequiredElement('finish-duration'),
  recordedAt: getRequiredElement('finish-recorded-at'),
});

const readExamineeInputValues = (): ExamineeInputValues => ({
  name: getRequiredElement<HTMLInputElement>('examinee-name').value,
  employeeNumber: (document.getElementById('examinee-number') as HTMLInputElement | null)?.value ?? null,
  department: (document.getElementById('examinee-department') as HTMLInputElement | null)?.value ?? null,
});

/** 受験終了時点の進行状況（submitResultへ送信する値）。 */
interface ExamProgress {
  elapsedSeconds: number;
  isTimedOut: boolean;
  /** 受験中に抑止した禁止操作の回数（9-5章, 11-2章 U列）。 */
  prohibitedOperationCount: number;
  /** 禁止操作のうち、問題文のコピー・外部からのペーストの文字数別内訳（9-5章, 11-2章 V列）。 */
  copyPasteBreakdown: CopyPasteBreakdown;
}

/**
 * 「採点」／「回答終了」ボタン押下時の処理（9-4章, 10章, 11章）：submitResultへ送信→
 * 受験者区分に応じて結果画面／終了画面へ切り替えて表示する（この時点の正解率は選択式のみの暫定値）。
 * 続けて記述式のバックグラウンド採点を開始し、社員区分の場合は完了までポーリングして最終値へ更新する。
 * 画面を閉じてもバックグラウンド採点処理（GAS側）はそのまま継続する（10-1章）。
 * 送信に失敗した場合は false を返す（呼び出し側で再試行できるよう画面状態は変更しない）。
 */
const finishExam = async (
  role: ExamineeRole,
  examineeValues: ExamineeInputValues,
  quizElements: QuizScreenElements,
  progress: ExamProgress,
): Promise<boolean> => {
  const { elapsedSeconds, isTimedOut } = progress;
  const payload: AnswerPayload = {
    examinee: {
      role,
      name: examineeValues.name,
      employeeNumber: examineeValues.employeeNumber ?? undefined,
      department: examineeValues.department ?? undefined,
    },
    answers: collectAnswers(quizElements.questionsContainer),
    elapsedSeconds,
    isTimedOut,
    prohibitedOperationCount: progress.prohibitedOperationCount,
    copyPasteBreakdown: progress.copyPasteBreakdown,
  };

  let response: SubmitResultResponse;
  try {
    response = await submitExamResult(payload);
  } catch (error) {
    window.alert('採点結果の送信に失敗しました。時間をおいて再度お試しください。');
    // eslint-disable-next-line no-console
    console.error('submitResult failed', error);
    return false;
  }

  quizElements.screen.style.display = 'none';
  const recordedAt = formatRecordedAt(new Date());
  const durationText = `${formatDurationJapanese(elapsedSeconds)}（${isTimedOut ? '時間切れ' : '時間内に終了'}）`;

  if (role === 'applicant') {
    const finishElements = getFinishScreenElements();
    finishElements.examineeName.textContent = examineeValues.name;
    finishElements.duration.textContent = durationText;
    finishElements.recordedAt.textContent = recordedAt;
    finishElements.screen.style.display = '';
  } else {
    const resultElements = getResultScreenElements();
    resultElements.examineeName.textContent = examineeValues.name;
    resultElements.examineeDetail.textContent = `${examineeValues.employeeNumber ?? ''} ／ ${examineeValues.department ?? ''}`;
    resultElements.duration.textContent = durationText;
    resultElements.recordedAt.textContent = recordedAt;
    populateScoreCmyk(resultElements.scoreCmyk, response.scoringResult.overallCorrectRate);
    resultElements.choiceSummary.textContent = `選択式の得点合計 ${response.scoringResult.totalScore}点（記述式は採点中です）`;
    renderCategoryScoreTable(resultElements.categoryTableBody, response.scoringResult.categoryScores);
    resultElements.screen.style.display = '';

    void pollDescriptiveScoring(response.resultId, resultElements);
  }

  startDescriptiveScoring(response.resultId, payload).catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error('startDescriptiveScoring failed', error);
  });

  return true;
};

/**
 * error が受験許可チェック（6-3章）の拒否エラーかどうかを判定する。
 * google.script.run の withFailureHandler が渡すエラーオブジェクトは、GASのサンドボックス化
 * された別のJSレルムで生成されるため、このページの `Error` コンストラクタとプロトタイプ
 * チェーンが一致せず `error instanceof Error` が false になりうる。そのため instanceof には
 * 頼らず、message プロパティの有無・内容のみで判定する。
 */
export const isPermissionDeniedError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null || !('message' in error)) {
    return false;
  }
  const message = (error as { message: unknown }).message;
  return typeof message === 'string' && message.includes(PERMISSION_DENIED_ERROR_MESSAGE);
};

/**
 * 「テスト開始」ボタン押下時の一連の処理（6-3章）：入力チェック→問題取得→
 * 受験画面への切り替え→タイマー開始→「採点」ボタンの配線。
 */
const startExam = async (): Promise<void> => {
  const role = document.body.dataset.role;
  if (!isExamineeRole(role)) {
    throw new Error(`role が不正です: ${String(role)}`);
  }

  const examineeValues = readExamineeInputValues();
  const validationError = validateExamineeInput(examineeValues, role);
  if (validationError !== null) {
    window.alert(validationError);
    return;
  }

  let questions: QuizQuestion[];
  try {
    questions = await fetchQuizQuestions(role, examineeValues.name);
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      window.alert(`${examineeValues.name}様は受験を許可されていません。`);
      return;
    }
    window.alert('問題の取得に失敗しました。時間をおいて再度お試しください。');
    // eslint-disable-next-line no-console
    console.error('fetchQuizQuestions failed', error);
    return;
  }

  getRequiredElement('start-screen').style.display = 'none';
  const quizElements = getQuizScreenElements();
  quizElements.screen.style.display = '';
  updateSubmitButtonLabel(quizElements, role);

  const answeredQuestionIds = new Set<string>();
  const handleAnswer = (questionId: string): void => {
    answeredQuestionIds.add(questionId);
    updateProgress(quizElements, answeredQuestionIds.size, questions.length);
    updateNavGridAnsweredState(quizElements.navGrid, answeredQuestionIds);
  };

  let prohibitedOperationCount = 0;
  let copyPasteBreakdown = createEmptyCopyPasteBreakdown();
  const handleBlockedOperation = (operation: BlockedOperation): void => {
    prohibitedOperationCount += 1;
    copyPasteBreakdown = recordBlockedOperation(copyPasteBreakdown, operation);
  };

  renderQuizQuestions(quizElements.questionsContainer, questions, handleAnswer, handleBlockedOperation);
  renderNavGrid(
    quizElements.navGrid,
    questions.map((question) => question.id),
    (questionId) => {
      document.querySelector(`[data-question-id="${questionId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  );
  updateProgress(quizElements, 0, questions.length);

  quizElements.jumpUnansweredButton.addEventListener('click', () => {
    jumpToFirstUnanswered(quizElements.questionsContainer, answeredQuestionIds);
  });

  // 可用性（12章）：タイマー動作中の再読み込みは回答内容を保持しないため、離脱前に警告する。
  const warnBeforeUnload = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
  };
  window.addEventListener('beforeunload', warnBeforeUnload);

  let elapsedSeconds = 0;
  let isTimedOut = false;

  const timer = createExamTimer({
    onTick: (seconds) => {
      elapsedSeconds = seconds;
      updateTimerDisplay(quizElements, seconds);
    },
    onTimeUp: () => {
      isTimedOut = true;
      showTimeoutState(quizElements);
    },
  });
  timer.start();

  // 送信に失敗した場合は操作を復元し、再試行できるようにする（黙って失敗させない）。
  const attemptSubmit = async (): Promise<void> => {
    quizElements.submitButton.disabled = true;
    const succeeded = await finishExam(role, examineeValues, quizElements, {
      elapsedSeconds,
      isTimedOut,
      prohibitedOperationCount,
      copyPasteBreakdown,
    });
    if (succeeded) {
      timer.stop();
      disableQuizControls(quizElements);
      window.removeEventListener('beforeunload', warnBeforeUnload);
      return;
    }
    quizElements.submitButton.disabled = false;
  };

  quizElements.submitButton.addEventListener('click', () => {
    void attemptSubmit();
  });
};

/** 開始画面の「テスト開始」ボタンにクリックハンドラを配線する。 */
export const bindStartButton = (): void => {
  const button = getRequiredElement<HTMLButtonElement>('start-test-button');
  button.addEventListener('click', () => {
    void startExam();
  });
};
