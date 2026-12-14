// Compare-page copy. Its own key, same idea as the files page: switching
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
    eyebrow: 'Comparison',
    title: 'Compare contracts',
    subtitle: 'Two versions, Word or PDF, in either order. The report stays in English and keeps Chinese quotations.',
    dashboard: 'Dashboard',
    fileA: 'Contract A',
    fileB: 'Contract B',
    dropIdle: 'Drop a DOCX or PDF here, or choose a file',
    dropActive: 'Drop to use this file',
    replaceHint: 'Drop another file to replace it, or choose a file',
    dropEmpty: 'Nothing usable was dropped.',
    dropKept: (count, name) => `${count} files dropped — kept “${name}”.`,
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
    readError: 'That file could not be read. Choose it again.',
    comments: 'Word comments',
    vs: 'vs',
  },
  zh: {
    eyebrow: '比对',
    title: '合同比较',
    subtitle: '上传两个版本，Word 或 PDF 都可以，顺序不限。报告为英文，中文原文照录。',
    dashboard: '首页',
    fileA: '合同 A',
    fileB: '合同 B',
    dropIdle: '把 DOCX 或 PDF 拖到这里，或点击选择',
    dropActive: '松开即可选用',
    replaceHint: '再拖一个文件即可替换，或点击选择',
    dropEmpty: '没有拖入可用的文件。',
    dropKept: (count, name) => `拖入了 ${count} 个文件，已保留「${name}」。`,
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
    readError: '这个文件读不出来。请再选一次。',
    comments: 'Word 批注',
    vs: '对比',
  },
};
