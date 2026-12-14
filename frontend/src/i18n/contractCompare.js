// Compare-panel copy. Its own key, same idea as the files page: switching
// here does not change visit reports or the file library. When the user has
// not chosen yet, follow a language they already picked elsewhere.
import { useState } from 'react';

const KEY = 'contractsLang';

export function initialContractsLang(storage = localStorage) {
  const own = storage.getItem(KEY);
  if (own === 'zh' || own === 'en') return own;
  for (const other of ['filesLang', 'vrLang']) {
    const value = storage.getItem(other);
    if (value === 'zh' || value === 'en') return value;
  }
  return 'en';
}

export function useContractsLang() {
  const [lang, setLangState] = useState(() => initialContractsLang());
  const setLang = (next) => {
    setLangState(next);
    localStorage.setItem(KEY, next);
  };
  return [lang, setLang];
}

export const COMPARE_STRINGS = {
  en: {
    title: 'Compare contracts',
    subtitle: 'Two versions, Word or PDF, in either order. The report stays in English and keeps Chinese quotations.',
    open: 'Compare',
    close: 'Close',
    fileA: 'Contract A',
    fileB: 'Contract B',
    choose: 'Choose file',
    hint: 'DOCX or PDF',
    start: 'Start comparison',
    starting: 'Starting…',
    newComparison: 'New comparison',
    downloadDocx: 'Download Word',
    downloadPdf: 'Download PDF',
    stillWorking: 'Still working. A full contract can take several minutes on the local model.',
    phases: {
      extract: 'Reading both files',
      facts: 'Checking prices, ports, and clauses',
      model: 'Comparing with the local model',
      verify: 'Checking the model against the source text',
      docx: 'Writing the Word report',
      pdf: 'Exporting PDF from the Word file',
      done: 'Report ready',
      error: 'Comparison stopped',
    },
    continuation: 'continuation',
    offline: 'The local model is offline. Comparison runs on the DGX through a loopback tunnel (CONTRACT_COMPARE_OLLAMA_URL), not a public address.',
    failed: 'The comparison failed. Nothing was saved to the contract library.',
    pdfFailed: 'The Word file is ready. The PDF export did not finish.',
    needBoth: 'Choose two contracts first.',
    typeError: 'Only DOCX and PDF files can be compared.',
    comments: 'Word comments',
    vs: 'vs',
  },
  zh: {
    title: '合同比较',
    subtitle: '上传两个版本，Word 或 PDF 都可以，顺序不限。报告为英文，中文原文照录。',
    open: '比较',
    close: '收起',
    fileA: '合同 A',
    fileB: '合同 B',
    choose: '选择文件',
    hint: 'DOCX 或 PDF',
    start: '开始比较',
    starting: '正在开始…',
    newComparison: '重新比较',
    downloadDocx: '下载 Word',
    downloadPdf: '下载 PDF',
    stillWorking: '还在处理。整本合同在本地模型上可能要几分钟。',
    phases: {
      extract: '正在读取两份合同',
      facts: '正在核对价格、港口和条款',
      model: '正在用本地模型比较',
      verify: '正在用原文核对模型结论',
      docx: '正在生成 Word 报告',
      pdf: '正在从 Word 导出 PDF',
      done: '报告已完成',
      error: '比较已停止',
    },
    continuation: '续写',
    offline: '本地模型不在线。比较通过回环隧道调用 DGX（CONTRACT_COMPARE_OLLAMA_URL），不走公网地址。',
    failed: '比较失败。合同库里没有新增文件。',
    pdfFailed: 'Word 已生成。PDF 导出没有完成。',
    needBoth: '请先选择两份合同。',
    typeError: '只能比较 DOCX 和 PDF。',
    comments: 'Word 批注',
    vs: '对比',
  },
};
