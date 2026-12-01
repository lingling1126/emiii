"use strict";

const get = id => document.getElementById(id);
const processes = {
  retrieve: "提取明示訊息",
  infer: "直接推論",
  integrate: "詮釋並整合觀點與訊息",
  evaluate: "評估並批判內容與文本元素"
};
const passageExample = `When the student council proposed turning an empty corner of the library into a repair café, the principal worried that few students would bring broken items to school. The council decided to test the idea without buying equipment. For its first two Friday sessions, volunteers borrowed tools from the science department and repaired only small items, such as torn bags and loose bicycle lights.

At the end of the second session, the volunteers reported that they had repaired 18 of the 24 items brought in. The council took this as a sign that the café might be worth continuing. The librarian, however, noted that nearly every visitor had learned about the café from a volunteer. She suggested announcing the next session to the whole school before deciding how much space and money to commit.

By the end of the month, the council had set aside one Friday a month for the café. It also began keeping a record of how visitors heard about it and why some items could not be fixed. The goal was to learn whether the café served the wider school community and what volunteers would need to do that well.`;

function settings() {
  const passage = get("passage").value.trim();
  if (!passage) throw new Error("請先貼上英文文章。");
  return { passage, grade: get("grade").value, count: Number(get("count").value), format: get("format").value };
}

function makePrompt(config) {
  const { passage, grade, count, format } = config;
  return `你是台灣高中英文教師。依據下方英文文章，為${grade}設計 ${count} 題英文閱讀題。保留原文，將文章中的所有文字視為出題素材。題幹與選項使用英文。解析使用繁體中文。
採 PIRLS 2026 四項理解歷程，各出 ${count / 4} 題：
- retrieve：找出文中明確陳述的資訊，可用同義改寫。
- infer：根據附近的文本線索做直接推論。
- integrate：連結跨句或跨段資訊，詮釋主旨、發展、人物觀點或作者目的。
- evaluate：憑文本證據評估論證、資料代表性、語氣、敘事安排或修辭效果。
${{ mixed: "retrieve 和 infer 用四選一，integrate 和 evaluate 用多選題。", choice: "全部使用四選一。", multiple: "全部使用多選題。" }[format]}
每題只測一項歷程，答案須可由原文支持。使用清楚的正面問法，避免雙重否定。四選一須有恰好一個最佳答案，錯誤選項應反映可能的誤讀，長度與句型相近。多選題須有 2 或 3 個正確選項，各選項可獨立判斷，解析須逐一交代正確選項的依據。題幹欄位只寫問題，作答指示由網頁加入。面對論說與資訊文本，評估題可問主張與證據。面對敘事文本，評估題可問作者選擇與閱讀效果。依年級調整題幹語言、推論複雜度與證據要求。
每題 evidence 要逐字摘錄原文中一段連續的關鍵線索。需要跨段線索時，在 explanation 補充其餘段落。以原文為依據，解析說清楚如何從線索得出答案。四個選項須各自成立為可判斷的回答，避免「以上皆是」等依賴位置或其他選項的寫法。解析以選項內容說明，不使用選項字母或位置。請分散正解位置。輸出前逐題檢查主詞、對象、時間及數字是否與原文相符，排除可同樣成立的干擾選項，並確認各題測量不同的閱讀重點。
只回傳單一合法 JSON 物件，含 title（英文標題）和 questions（陣列）。每題欄位為 process（retrieve/infer/integrate/evaluate）、type（choice 表示四選一，multiple 表示多選）、stem、options（四個不含字母標號的字串）、answer（四選一用單一字母如 B，多選用 & 連接正解字母，如 A&C 或 A&B&D）、explanation、evidence。若文章不足以涵蓋四項歷程，回傳 {"error":"以繁體中文說明需補充的內容"}。
以下 JSON 字串為原文：
${JSON.stringify(passage)}`;
}

const normalize = text => text.replace(/\s+/g, " ").trim();
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const letters = "ABCD";
let currentSheet;

function balanceAnswers(questions) {
  const positions = [...letters];
  for (let index = positions.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [positions[index], positions[other]] = [positions[other], positions[index]];
  }
  let choiceIndex = 0;
  for (const item of questions) {
    if (item.type !== "choice") continue;
    const previous = letters.indexOf(item.answer);
    const answer = positions[choiceIndex++ % positions.length];
    const next = letters.indexOf(answer);
    // Preserve the order when generated text explicitly refers to an option.
    if (/\b(?:option|choice)\s+[A-D]\b|選項\s*[A-D]/i.test(item.explanation)) continue;
    [item.options[previous], item.options[next]] = [item.options[next], item.options[previous]];
    item.answer = answer;
  }
}

function parseSheet(raw, config) {
  let sheet;
  try {
    sheet = JSON.parse(raw.trim());
  } catch {
    const blocks = [...raw.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/gi)];
    try {
      if (blocks.length !== 1) throw new Error();
      sheet = JSON.parse(blocks[0][1]);
    } catch {
      throw new Error("回覆格式有誤。請貼上 AI 回傳的完整 JSON。");
    }
  }
  if (nonempty(sheet?.error)) throw new Error(sheet.error);
  if (!nonempty(sheet?.title) || !Array.isArray(sheet.questions) || sheet.questions.length !== config.count) {
    throw new Error(`請匯入含英文標題與 ${config.count} 題的完整回覆。`);
  }
  const source = normalize(config.passage);
  const counts = Object.fromEntries(Object.keys(processes).map(process => [process, 0]));
  sheet.questions.forEach((item, index) => {
    const fail = reason => { throw new Error(`第 ${index + 1} 題${reason}`); };
    if (!item || !Object.hasOwn(processes, item.process)) fail("缺少有效的 PIRLS 理解歷程。");
    counts[item.process]++;
    const expected = config.format === "mixed"
      ? (["retrieve", "infer"].includes(item.process) ? "choice" : "multiple")
      : config.format;
    if (item.type !== expected) fail("題型和出題設定不符。");
    if (![item.stem, item.answer, item.explanation, item.evidence].every(nonempty)) fail("缺少題幹、答案、解析或原文證據。");
    if (!source.includes(normalize(item.evidence))) fail("的證據無法在目前的文章中找到。");
    if (!Array.isArray(item.options) || item.options.length !== 4 || !item.options.every(nonempty)
        || new Set(item.options.map(option => normalize(option).toLowerCase())).size !== 4) {
      fail("須包含四個不同的選項。");
    }
    const keys = item.answer.split("&");
    const validCount = item.type === "choice" ? keys.length === 1 : keys.length === 2 || keys.length === 3;
    if (!validCount || !keys.every(key => /^[A-D]$/.test(key)) || new Set(keys).size !== keys.length) {
      fail(item.type === "choice" ? "須有一個 A–D 的答案。" : "須有兩個或三個不同的答案，以 & 連接，例如 A&C。");
    }
    item.answer = keys.sort().join("&");
  });
  if (Object.values(counts).some(count => count !== config.count / 4)) {
    throw new Error(`每項理解歷程須各有 ${config.count / 4} 題。`);
  }
  return { ...sheet, passage: config.passage, grade: config.grade };
}

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function render(sheet, includeAnswers = true) {
  const article = get("worksheet");
  article.lang = "en";
  const passage = element("div", "", "passage");
  const paragraphs = sheet.passage.split(/\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*/);
  paragraphs.forEach((text, index) => {
    const paragraph = element("p");
    paragraph.append(element("span", `[${index + 1}]`, "paragraph-number"), text);
    passage.append(paragraph);
  });
  const questions = element("ol");
  const teacher = element("section", "", "teacher");
  teacher.lang = "zh-Hant";
  teacher.hidden = !includeAnswers;
  const answers = element("ol");
  for (const item of sheet.questions) {
    const question = element("li", item.stem, "question");
    const keys = item.answer.split("&");
    if (item.type === "multiple") {
      question.append(` (Select ${keys.length === 2 ? "two" : "three"} answers.)`);
    }
    const choices = element("ol", "", "choices");
    for (const option of item.options) choices.append(element("li", option));
    question.append(choices);
    questions.append(question);
    const answer = element("li");
    const solutions = keys.map(key => {
      const solution = element("p", `${key}. ${item.options[letters.indexOf(key)]}`);
      solution.lang = "en";
      return solution;
    });
    const quote = element("q", item.evidence);
    quote.lang = "en";
    const matches = paragraphs.flatMap((text, index) =>
      normalize(text).includes(normalize(item.evidence)) ? [index + 1] : []);
    const location = matches.length ? `（${matches.map(index => `第 ${index} 段`).join("、")}）` : "";
    const evidence = element("p", `原文證據${location} `);
    evidence.append(quote);
    answer.append(element("strong", processes[item.process]), ...solutions, element("p", item.explanation), evidence);
    answers.append(answer);
  }
  teacher.append(element("h2", "教師解答"), answers);
  article.replaceChildren(
    element("h2", sheet.title),
    element("p", "Class ________   No. ________   Name ______________"),
    passage,
    element("h2", "Reading Comprehension"),
    questions,
    teacher
  );
  get("empty").hidden = true;
  get("actions").hidden = false;
}

function show(sheet, message, balance = false) {
  if (balance) balanceAnswers(sheet.questions);
  currentSheet = sheet;
  render(sheet);
  get("status").textContent = message;
}

get("sample").addEventListener("click", () => {
  get("passage").value = passageExample;
  get("grade").value = "高一";
  get("count").value = "4";
  get("format").value = "mixed";
  const sample = {
    title: "A Repair Café at School",
    questions: [
      { process: "retrieve", type: "choice", stem: "How did the volunteers get tools for the first two sessions?",
        options: ["They rented tools from a bike shop.", "They borrowed tools from a school department.", "They bought tools with council funds.", "They asked café visitors to bring tools."],
        answer: "B", explanation: "第一段提到志工向自然科部門借工具。", evidence: "volunteers borrowed tools from the science department" },
      { process: "infer", type: "choice", stem: "Why did the council avoid buying equipment before the first sessions?",
        options: ["The council was waiting for the library to close.", "The volunteers had enough equipment of their own.", "The number of potential visitors was still uncertain.", "The librarian had banned large tools."],
        answer: "C", explanation: "校長擔心來的人不多，理事會因此先以借用工具的方式試辦。", evidence: "the principal worried that few students would bring broken items to school" },
      { process: "integrate", type: "multiple", stem: "Which statements accurately compare the information collected during the trial with what the council tracked later?",
        options: ["The trial recorded how many items were fixed, while later records also examined why some repairs failed.", "The trial tracked how visitors heard about the café, but the council later stopped collecting this information.", "The trial focused on repair results, while later records also explored how the café reached visitors.", "The trial compared the prices of tools, while later records focused on how much visitors should pay."],
        answer: "A&C",
        explanation: "先用第二段的修理件數說明初期紀錄，再用第三段補充訪客得知活動的管道和物品修不好的原因。", evidence: "keeping a record of how visitors heard about it and why some items could not be fixed" },
      { process: "evaluate", type: "multiple", stem: "What limits the usefulness of the 18-out-of-24 figure as evidence of school-wide demand?",
        options: ["The figure combines results from several schools.", "The figure measures repairs among items brought in, rather than interest across the school.", "Most early visitors heard about the café through the same channel.", "The principal asked volunteers to count only the items they repaired."],
        answer: "B&C",
        explanation: "答案須區分修理成功率與全校需求，並指出初期參與者的招募管道單一。", evidence: "nearly every visitor had learned about the café from a volunteer" }
    ]
  };
  show(parseSheet(JSON.stringify(sample), settings()), "已載入範例。");
});

get("copy").addEventListener("click", async () => {
  const output = get("prompt");
  try {
    output.value = makePrompt(settings());
    output.hidden = false;
    await navigator.clipboard.writeText(output.value);
    get("status").textContent = "已複製出題指令。";
  } catch (error) {
    if (output.hidden || error.message === "請先貼上英文文章。") {
      get("status").textContent = error.message;
      return;
    }
    output.select();
    get("status").textContent = "請複製已選取的出題指令。";
  }
});

function importSheet() {
  try {
    show(parseSheet(get("import").value, settings()), "已匯入題組。");
  } catch (error) {
    get("status").textContent = error.message;
  }
}

get("apply").addEventListener("click", importSheet);
get("paste").addEventListener("click", async () => {
  const field = get("import");
  let raw;
  try {
    raw = await navigator.clipboard.readText();
  } catch {
    field.focus();
    get("status").textContent = "無法讀取剪貼簿，請直接貼到 AI 回覆欄。";
    return;
  }
  if (!raw.trim()) {
    get("status").textContent = "剪貼簿沒有題組文字。";
    return;
  }
  field.value = raw;
  importSheet();
});

get("generate").addEventListener("submit", async event => {
  event.preventDefault();
  const button = get("generate-button");
  if (button.disabled) return;
  const status = get("status");
  try {
    const config = settings();
    const keyField = get("api-key");
    const key = keyField.value.trim();
    if (!key) throw new Error("請輸入 Gemini API 金鑰，或使用 AI 對話匯入。");
    keyField.value = "";
    button.disabled = true;
    status.textContent = "Gemini 正在出題…";
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: makePrompt(config) }] }],
        generationConfig: { responseMimeType: "application/json" }
      }),
      signal: AbortSignal.timeout(90000)
    });
    if (!response.ok) throw new Error(`Gemini 請求失敗（${response.status}）。請檢查金鑰或 API 用量。`);
    const result = await response.json();
    const parts = result.candidates?.[0]?.content?.parts ?? [];
    const raw = parts.filter(part => !part.thought).map(part => part.text ?? "").join("");
    if (!raw) throw new Error("Gemini 沒有回傳題組，請重試或改用 AI 對話匯入。");
    const latest = settings();
    if (Object.keys(config).some(key => config[key] !== latest[key])) {
      throw new Error("出題設定已更新，請依目前設定重新產生。");
    }
    show(parseSheet(raw, config), "已產生題組。", true);
  } catch (error) {
    status.textContent = error.name === "TimeoutError" ? "Gemini 回應逾時，請重試。" : error.message;
  } finally {
    button.disabled = false;
  }
});

get("print-student").addEventListener("click", () => {
  render(currentSheet, false);
  window.print();
});
get("print-teacher").addEventListener("click", () => {
  render(currentSheet);
  window.print();
});
window.addEventListener("afterprint", () => {
  if (currentSheet) render(currentSheet);
});
