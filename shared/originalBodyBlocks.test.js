import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  blocksToMarkdown,
  collapseProseSpaces,
  hasPreservedLetterhead,
  isChromeParagraph,
  isReportTypePlaceholder,
  stripReportTypePlaceholder,
  HEADER_META_KEYS,
  letterheadAuthorName,
  letterheadHeaderMeta,
  mergeLetterheadHeaderMeta,
  isRecoveredAppendixHeading,
  parseOriginalBody,
  rejoinLabelWraps,
  withLetterheadHeaderMeta,
} from './originalBodyBlocks.js'

const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/alpine-grid-original.md')

const looseLists = [
  'Lead sentence here.',
  '',
  '1.  In general machine accuracy and cutting capacity of our machine is',
  '    much better',
  '',
  '2.  There are more issues of the first machine than the second, like',
  '    alarm/alert on temperature. But it is protecting  the machine in a',
  '    safe working condition.',
  '',
  'A section title without a period',
  '',
  '1.  Table type and latest specification we received this Monday.',
  '',
  '2.  I mentioned the price and delivery time difference',
  '',
  '3.  Suggested again several technical points: full hydrostatic, full casted part,',
  '    sufficient reference.',
  '',
  '4.  Early next week, the institute will carry out a soil',
  '    investigation report for the yard.',
  '',
  '(Maybe it is still a chance to change some of machines back to gantry',
  'type, I feel)',
  '',
  '5.  Exchange with the commercial lead about basic',
  '    contract term.',
].join('\n')

test('loose numbered lists and wrapped lines stay one list with 1, 2, 3', () => {
  const blocks = parseOriginalBody(looseLists)
  const lists = blocks.filter((block) => block.type === 'list' && block.ordered)
  assert.equal(lists.length, 3)
  assert.equal(lists[0].start, 1)
  assert.deepEqual(lists[0].items, [
    'In general machine accuracy and cutting capacity of our machine is much better',
    'There are more issues of the first machine than the second, like alarm/alert on temperature. But it is protecting the machine in a safe working condition.',
  ])
  assert.equal(lists[1].start, 1)
  assert.equal(lists[1].items.length, 4)
  assert.match(lists[1].items[0], /Table type and latest specification/)
  assert.match(lists[1].items[2], /full hydrostatic, full casted part, sufficient reference/)
  assert.match(lists[1].items[3], /carry out a soil investigation report/)
  assert.doesNotMatch(lists[1].items[3], /soil\s*\n/)
})

test('a parenthetical aside between items 4 and 5 stays visible and the next item starts at 5', () => {
  const blocks = parseOriginalBody(looseLists)
  const aside = blocks.find((block) => block.aside)
  assert.ok(aside)
  assert.match(aside.text, /^\(Maybe it is still a chance[\s\S]*I feel\)$/)
  const after = blocks.slice(blocks.indexOf(aside) + 1).find((block) => block.type === 'list')
  assert.equal(after.start, 5)
  assert.match(after.items[0], /Exchange with the commercial lead about basic contract term/)
  const md = blocksToMarkdown(blocks)
  assert.match(md, /\(Maybe it is still a chance to change some of machines back to gantry type, I feel\)/)
  assert.match(md, /^5\. Exchange with the commercial lead/m)
  // The aside is not absorbed into item 4.
  const item4 = blocks.find((block) => block.type === 'list' && block.items?.[3])
  assert.doesNotMatch(item4.items[3], /Maybe it is still a chance/)
})

test('bullet lists also group across loose blank lines', () => {
  const blocks = parseOriginalBody([
    '- Customer got in general a good impression',
    '',
    '- non-critical workpiece of their own',
  ].join('\n'))
  const lists = blocks.filter((block) => block.type === 'list')
  assert.equal(lists.length, 1)
  assert.equal(lists[0].ordered, false)
  assert.deepEqual(lists[0].items, [
    'Customer got in general a good impression',
    'non-critical workpiece of their own',
  ])
})

test('ragged extra spaces collapse in prose and lists, not inside meaning', () => {
  assert.equal(collapseProseSpaces('protecting  the machine'), 'protecting the machine')
  assert.equal(collapseProseSpaces('part,  sufficient reference'), 'part, sufficient reference')
  const blocks = parseOriginalBody('The Japanese  machine is in  the hydrostatic oil system of the current  machine.')
  assert.equal(blocks[0].text, 'The Japanese machine is in the hydrostatic oil system of the current machine.')
})

test('broken form labels such as Parti cipants rejoin, without gluing Power generation', () => {
  assert.equal(rejoinLabelWraps('Parti cipants Customer'), 'Participants Customer')
  assert.equal(rejoinLabelWraps('Reason / Purpose of visit'), 'Reason / Purpose of visit')
  assert.equal(rejoinLabelWraps('Date of Visit'), 'Date of Visit')
  const blocks = parseOriginalBody(readFileSync(fixturePath, 'utf8'))
  const htmlish = JSON.stringify(blocks)
  assert.match(htmlish, /Participants|Customer/)
  assert.doesNotMatch(htmlish, /Parti cipants/)
  const meta = blocks.find((block) => block.type === 'meta')
  const industry = meta.fields.find((field) => field.key === 'industry')
  assert.equal(industry.value, 'Power generation')
  assert.ok(hasPreservedLetterhead(readFileSync(fixturePath, 'utf8')))
})

test('a letterhead and participants table become meta fields and attendee groups', () => {
  const blocks = parseOriginalBody(readFileSync(fixturePath, 'utf8'))
  assert.equal(blocks[0].type, 'heading')
  const meta = blocks.find((block) => block.type === 'meta')
  const attendees = blocks.find((block) => block.type === 'attendees')
  assert.ok(meta)
  assert.ok(attendees)
  const byKey = Object.fromEntries(meta.fields.map((field) => [field.key, field.value]))
  assert.equal(byKey.recipients, 'M. Turner, L. Bennett, Dr. Mornhill, Dr. Brocklane')
  assert.equal(byKey.industry, 'Power generation')
  assert.equal(byKey.machineType, 'Milling machine')
  assert.equal(byKey.quotationNo, '18.0008')
  const customer = attendees.groups.find((group) => /customer/i.test(group.label))
  const workshop = attendees.groups.find((group) => /workshop/i.test(group.label))
  assert.deepEqual(customer.people, [
    'Mr. Xu (Plant manager (Equipment))',
    'Mr. Zhang (Process planner (Equipment))',
    'Mr. Wang Guo Qiang (Head of purchasing dept. (ALPINE))',
    'Mr. Sun Le Ping (Process eng. (ALPINE))',
  ])
  assert.deepEqual(workshop.people, ['Helena Frost'])
  assert.equal(blocks.filter((block) => block.type === 'table').length, 2)
  const md = blocksToMarkdown(blocks)
  assert.match(md, /## Attendees/)
  assert.match(md, /\*\*Customer:\*\*/)
  assert.match(md, /Mr\. Wang Guo Qiang/)
  assert.doesNotMatch(md, /Parti cipants/)
  assert.doesNotMatch(md, /Please select type of report/i)
})

test('leftover Word chrome is dropped on parse and export', () => {
  const blocks = parseOriginalBody('Please select type of report\n\nThe shop reported a drive problem.')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].text, 'The shop reported a drive problem.')
  assert.doesNotMatch(blocksToMarkdown(blocks), /Please select type of report/i)
  assert.equal(isChromeParagraph('Please select type of report'), true)
  assert.equal(isChromeParagraph('Visit Report'), true)
  assert.equal(isChromeParagraph('拜访报告'), true)
  assert.equal(isChromeParagraph('Telephone Call Report'), false)
  const bare = parseOriginalBody('Visit Report\n\nThe shop reported a drive problem.')
  assert.equal(bare[0].text, 'The shop reported a drive problem.')
  assert.doesNotMatch(blocksToMarkdown(bare), /^Visit Report$/m)
})

test('the unselected report-type line is dropped, and real headings stay', () => {
  const lines = [
    'Please select type of report',
    '  please select type of report  ',
    'PLEASE SELECT TYPE OF REPORT',
    'Please select type of report:',
    'Please select type of report.',
    'Please select type of report：',
    'Please\u00a0select type of report',
    '**Please select type of report**',
    '# Please select type of report',
    '# **Please select type of report:**',
    '**[Please select type of report]{.underline}**',
    '- Please select type of report',
  ]
  for (const line of lines) {
    assert.equal(isReportTypePlaceholder(line), true, line)
    assert.equal(isChromeParagraph(line), true, line)
    const blocks = parseOriginalBody([
      line,
      'Trip Report',
      '',
      'The shop reported a drive problem.',
      '',
      'Service Report',
      '',
      'They left the dropdown on Please select type of report.',
      '',
      '**Visit Report**',
    ].join('\n'))
    const md = blocksToMarkdown(blocks)
    assert.equal((md.match(/Please select type of report/gi) || []).length, 1, line)
    assert.match(md, /They left the dropdown on Please select type of report\./)
    assert.match(md, /Trip Report/)
    assert.match(md, /Service Report/)
    assert.match(md, /Visit Report/)
    assert.match(md, /The shop reported a drive problem/)
    assert.ok(md.indexOf('Trip Report') < md.indexOf('Please select type of report'), line)
  }

  const glued = parseOriginalBody('**Please select type of report**\nThe shop reported a drive problem.')
  assert.equal(glued.length, 1)
  assert.equal(glued[0].text, 'The shop reported a drive problem.')

  const listed = parseOriginalBody([
    '- Trip notes',
    '- Please select type of report',
    '- Service notes',
  ].join('\n'))
  assert.equal(listed.length, 1)
  assert.deepEqual(listed[0].items, ['Trip notes', 'Service notes'])

  const sentence = 'They left the dropdown on Please select type of report.\n'
  assert.equal(stripReportTypePlaceholder(sentence), sentence)
  const kept = 'Trip Report\n\nService Report\n\n**Visit Report**\n'
  assert.equal(stripReportTypePlaceholder(kept), kept)
  assert.equal(isReportTypePlaceholder('Trip Report'), false)
  assert.equal(isReportTypePlaceholder('Service Report'), false)
  assert.equal(isReportTypePlaceholder('Visit Report'), false)
  assert.equal(isReportTypePlaceholder('Telephone Call Report'), false)
  assert.equal(isChromeParagraph('Trip Report'), false)
  assert.equal(isChromeParagraph('Service Report'), false)
})

test('bold underlined labels stay section titles and export keeps the source markers', () => {
  const source = [
    '**[Project briefing:]{.underline}**',
    '',
    'The parent company is ***Example Power Research Institute Co., Ltd.***, a research unit.',
    '',
    '[]',
    '',
    '[] []',
  ].join('\n')
  const blocks = parseOriginalBody(source)
  assert.equal(blocks[0].type, 'heading')
  assert.equal(blocks[0].section, true)
  assert.equal(blocks[0].text, '**[Project briefing:]{.underline}**')
  assert.equal(blocks[1].type, 'paragraph')
  assert.match(blocks[1].text, /\*\*\*Example Power Research Institute Co\., Ltd\.\*\*\*/)
  assert.equal(blocks[2].text, '[]')
  assert.equal(blocks[3].text, '[] []')
  const md = blocksToMarkdown(blocks)
  assert.match(md, /\*\*\[Project briefing:\]\{\.underline\}\*\*/)
  assert.match(md, /\*\*\*Example Power Research Institute Co\., Ltd\.\*\*\*/)
  assert.match(md, /^\[\]$/m)
  assert.match(md, /^\[\] \[\]$/m)
})

const HEADER_GRID = [
  'Telephone Call Report',
  '',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| To                 | A. Example           |     | Fax                | C. Example         |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| CC                 | B. Example           |     | Date               | August 19, 2022    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Company            | Example Plant        |     | Phone              | 555-0100           |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Place / Country    | Baoji                |     | Industry           | Engines            |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Date of Visit      | August 18, 2022      |     | Quotation No.      |                    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Machine / Type     | KC 130               |     |                    |                    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '',
  'The call covered the project briefing.',
].join('\n')

test('a letterhead table fills the six Report Header keys and skips Date and From', () => {
  const meta = letterheadHeaderMeta(HEADER_GRID)
  assert.deepEqual(meta, {
    recipients: 'A. Example',
    cc: 'B. Example',
    location: 'Baoji',
    industry: 'Engines',
    machineType: 'KC 130',
  })
  assert.equal(Object.hasOwn(meta, 'quotationNo'), false)
  assert.equal(HEADER_META_KEYS.includes('letterDate'), false)
  assert.equal(HEADER_META_KEYS.includes('dateOfVisit'), false)
  assert.equal(HEADER_META_KEYS.includes('from'), false)
  assert.doesNotMatch(JSON.stringify(meta), /August 18, 2022|August 19, 2022|555-0100|C\. Example/)
})

test('header meta stays empty when the letterhead has no Report Header fields', () => {
  const body = [
    '+---------+------------------+',
    '| Date    | August 19, 2022  |',
    '+---------+------------------+',
    '| Company | Example Plant    |',
    '+---------+------------------+',
    '',
    'The call covered the project briefing.',
  ].join('\n')
  assert.deepEqual(letterheadHeaderMeta(body), {})
})

test('a recovered header appendix can fill empty Report Header keys', () => {
  const body = [
    'The call covered the project briefing.',
    '',
    'Text recovered from the header',
    '',
    'To',
    '',
    'A. Example',
    '',
    'CC',
    '',
    'B. Example',
    '',
    'Place / Country',
    '',
    'Baoji',
    '',
    'Industry',
    '',
    'Engines',
    '',
    'Machine / Type',
    '',
    'KC 130',
    '',
    'Quotation No.',
    '',
    'Date',
    '',
    'August 19, 2022',
    '',
    'From',
    '',
    'C. Example',
  ].join('\n')
  const meta = letterheadHeaderMeta(body)
  assert.deepEqual(meta, {
    recipients: 'A. Example',
    cc: 'B. Example',
    location: 'Baoji',
    industry: 'Engines',
    machineType: 'KC 130',
  })
  assert.equal(Object.hasOwn(meta, 'quotationNo'), false)
  assert.doesNotMatch(JSON.stringify(meta), /August 19, 2022|C\. Example/)
  assert.equal(letterheadAuthorName(body), 'C. Example')
  assert.equal(mergeLetterheadHeaderMeta({}, body).author, 'C. Example')
})

test('recovered appendix sections are hidden from the parsed body, and letterhead keys are still read', () => {
  const body = [
    'The mill walk-through covered the new grinders.',
    '',
    'Text recovered from the document body',
    '',
    'Workpiece material: alloy steel.',
    '',
    'The customer budget is still under review.',
    '',
    'Text recovered from text boxes',
    '',
    'A note from a text box.',
    '',
    'Text recovered from the header',
    '',
    'To',
    '',
    'A. Example',
  ].join('\n')
  const blocks = parseOriginalBody(body)
  const text = blocks.map((block) => block.text || '').join('\n')
  assert.match(text, /The mill walk-through covered the new grinders/)
  assert.equal(isRecoveredAppendixHeading('Text recovered from the document body'), true)
  assert.equal(isRecoveredAppendixHeading('# Text recovered from the footer'), true)
  assert.equal(isRecoveredAppendixHeading('从文档正文中恢复的文字'), true)
  assert.equal(isRecoveredAppendixHeading('The mill walk-through covered the new grinders.'), false)
  assert.doesNotMatch(text, /Text recovered from the document body/)
  assert.doesNotMatch(text, /Workpiece material/)
  assert.doesNotMatch(text, /customer budget/)
  assert.doesNotMatch(text, /A note from a text box/)
  assert.doesNotMatch(text, /Text recovered from the header/)
  assert.doesNotMatch(text, /A\. Example/)
  assert.equal(letterheadHeaderMeta(body).recipients, 'A. Example')
  const md = blocksToMarkdown(blocks)
  assert.doesNotMatch(md, /Text recovered from/)
  assert.doesNotMatch(md, /Workpiece material/)
  const zh = '会谈记录。\n\n从文档正文中恢复的文字\n\n这段不应显示。'
  const zhText = parseOriginalBody(zh).map((block) => block.text || '').join('\n')
  assert.match(zhText, /会谈记录/)
  assert.doesNotMatch(zhText, /不应显示/)
  assert.doesNotMatch(zhText, /从文档正文中恢复的文字/)
})

test('a value already saved in meta wins over a letterhead prefill', () => {
  const saved = mergeLetterheadHeaderMeta(
    { recipients: 'Saved Name', location: '' },
    HEADER_GRID,
  )
  assert.equal(saved.recipients, 'Saved Name')
  assert.equal(saved.location, 'Baoji')
  assert.equal(saved.cc, 'B. Example')
  assert.equal(saved.author, 'C. Example')
  const content = withLetterheadHeaderMeta({
    bodySource: 'original',
    originalBody: HEADER_GRID,
    meta: { industry: 'Already filed' },
  })
  assert.equal(content.meta.industry, 'Already filed')
  assert.equal(content.meta.machineType, 'KC 130')
  assert.equal(content.meta.author, 'C. Example')
  assert.equal(content.originalBody, HEADER_GRID)
})

const FROM_GRID = [
  'Telephone Call Report',
  '',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| To                 | A. Example           |     | From               | Ada North          |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| CC                 | B. Example           |     | Date               | August 19, 2022    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Company            | Example Plant        |     | Phone              | 555-0100           |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Place / Country    | Baoji                |     | Industry           | Engines            |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Date of Visit      | August 18, 2022      |     | Quotation No.      |                    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Machine / Type     | KC 130               |     | Fax                | 555-0199           |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '',
  'The call covered the project briefing.',
].join('\n')

test('letterhead From is copied into meta.author, and a saved author wins', () => {
  assert.equal(letterheadAuthorName(FROM_GRID), 'Ada North')
  assert.equal(HEADER_META_KEYS.includes('author'), false)
  assert.equal(Object.hasOwn(letterheadHeaderMeta(FROM_GRID), 'author'), false)
  const meta = mergeLetterheadHeaderMeta({}, FROM_GRID)
  assert.equal(meta.author, 'Ada North')
  assert.equal(meta.recipients, 'A. Example')
  assert.doesNotMatch(JSON.stringify(meta), /555-0199|August 18, 2022|August 19, 2022/)
  const saved = mergeLetterheadHeaderMeta({ author: 'Saved Author' }, FROM_GRID)
  assert.equal(saved.author, 'Saved Author')
})

test('a name in the bare Fax slot can be the author when From is missing', () => {
  assert.equal(letterheadAuthorName(HEADER_GRID), 'C. Example')
  assert.equal(mergeLetterheadHeaderMeta({}, HEADER_GRID).author, 'C. Example')
})

test('a fax number, Telefax, Phone, CC, or To is not used as the author', () => {
  const faxNumber = [
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| To                 | A. Example           |     | Fax                | 555-0199           |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| CC                 | B. Example           |     | Date               | August 19, 2022    |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| Company            | Example Plant        |     | Phone              | 555-0100           |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| Telefax            | +1 555 010 0199      |     |                    |                    |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
  ].join('\n')
  assert.equal(letterheadAuthorName(faxNumber), '')
  assert.equal(Object.hasOwn(mergeLetterheadHeaderMeta({}, faxNumber), 'author'), false)
  assert.equal(letterheadAuthorName('To: A. Example\nCC: B. Example\nPhone: 555-0100\n'), '')
})

const TODO_SIMPLE_TABLE = [
  '  ---------------------------------------------------- --------------------------- --------------------',
  '  [To do:]{.underline}                                 [Responsible]{.underline}   [Date]{.underline}',
  '',
  '  Update the quotation by replacing the milling head   F. Example/WAV               Dec.. 9',
  '',
  '  to do                                                responsible                 date',
  '  ---------------------------------------------------- --------------------------- --------------------',
  '',
  '  -----------------------------------------------------------------------',
  '  [Mill Status / Plant Status]{.underline}',
  '',
  '  mill status / plant status',
  '  -----------------------------------------------------------------------',
].join('\n')

test('a leftover To-do header row is hidden and the real item is kept', () => {
  const blocks = parseOriginalBody(TODO_SIMPLE_TABLE)
  const table = blocks.find((block) => block.type === 'table')
  assert.ok(table)
  assert.equal(table.header.length, 3)
  assert.match(table.header[0], /To do:/)
  assert.match(table.header[1], /Responsible/)
  assert.match(table.header[2], /\[Date\]/)
  assert.equal(table.rows.length, 1)
  assert.match(table.rows[0][0], /Update the quotation by replacing the milling head/)
  assert.equal(table.rows[0][1], 'F. Example/WAV')
  assert.equal(table.rows[0][2], 'Dec.. 9')
  const flat = [table.header, ...table.rows].flat().join('\n')
  assert.doesNotMatch(flat, /^to do$/m)
  assert.doesNotMatch(flat, /^responsible$/m)
  assert.doesNotMatch(flat, /^date$/m)
  const md = blocksToMarkdown(blocks)
  assert.match(md, /Update the quotation by replacing the milling head/)
  assert.doesNotMatch(md, /\| to do \|/i)
  const text = blocks.map((block) => block.text || '').join('\n')
  assert.match(text, /Mill Status \/ Plant Status/)
  assert.doesNotMatch(text, /mill status \/ plant status/)
})

test('a leftover header row is also dropped from pipe and grid tables, but a real item is kept', () => {
  const pipe = [
    '| [To do:]{.underline} | [Responsible]{.underline} | [Date]{.underline} |',
    '| --- | --- | --- |',
    '| Update the quotation by replacing the milling head | F. Example/WAV | Dec.. 9 |',
    '| to do | responsible | date |',
  ].join('\n')
  const pipeTable = parseOriginalBody(pipe).find((block) => block.type === 'table')
  assert.equal(pipeTable.rows.length, 1)
  assert.match(pipeTable.rows[0][0], /Update the quotation/)
  assert.equal(pipeTable.rows[0][1], 'F. Example/WAV')

  const kept = parseOriginalBody([
    '| [To do:]{.underline} | [Responsible]{.underline} | [Date]{.underline} |',
    '| --- | --- | --- |',
    '| to do | F. Example/WAV | Dec. 9 |',
  ].join('\n')).find((block) => block.type === 'table')
  assert.equal(kept.rows.length, 1)
  assert.equal(kept.rows[0][0], 'to do')
  assert.equal(kept.rows[0][1], 'F. Example/WAV')

  const grid = [
    '+--------------------------+----------------------------+----------------------+',
    '| [To do:]{.underline}     | [Responsible]{.underline}  | [Date]{.underline}   |',
    '+--------------------------+----------------------------+----------------------+',
    '| Update the quotation     | F. Example/WAV             | Dec.. 9              |',
    '+--------------------------+----------------------------+----------------------+',
    '| to do                    | responsible                | date                 |',
    '+--------------------------+----------------------------+----------------------+',
  ].join('\n')
  const gridTable = parseOriginalBody(grid).find((block) => block.type === 'table')
  assert.equal(gridTable.header, null)
  assert.equal(gridTable.rows.length, 2)
  assert.match(gridTable.rows[0][0], /To do:/)
  assert.match(gridTable.rows[1][0], /Update the quotation/)
  assert.equal(gridTable.rows.some((row) => row.map((cell) => String(cell).trim().toLowerCase()).join('|') === 'to do|responsible|date'), false)
})

const jinguiLetterheadPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/guangxi-jingui-letterhead.md')

test('Guangxi Jingui stacked participants stay in the attendees block, with reason still in meta', () => {
  const source = readFileSync(jinguiLetterheadPath, 'utf8')
  const blocks = parseOriginalBody(source)
  const meta = blocks.find((block) => block.type === 'meta')
  const attendees = blocks.find((block) => block.type === 'attendees')
  assert.ok(meta)
  assert.ok(attendees)
  const byKey = Object.fromEntries(meta.fields.map((field) => [field.key, field.value]))
  assert.equal(byKey.reason, 'Tech. discussion on latest tech. requirements to grinders')
  assert.match(byKey.company, /APP Guangxi Jingui/)
  const customer = attendees.groups.find((group) => /customer/i.test(group.label))
  const herkules = attendees.groups.find((group) => /herkules/i.test(group.label))
  assert.deepEqual(customer.people, [
    'Mr. Lawrence LIM (Project Chief)',
    'Mr. TU Yaning (Rollshop leader)',
    'Mr. XU Wei (Project coordinator)',
  ])
  assert.deepEqual(herkules.people, ['R. Klews', 'G. Lewis'])
  const listed = JSON.stringify(attendees)
  assert.doesNotMatch(listed, /participant customer/i)
  assert.doesNotMatch(listed, /participant herkules/i)
  assert.doesNotMatch(listed, /\bfunction\b/i)
  const md = blocksToMarkdown(blocks)
  for (const name of ['Mr. Lawrence LIM', 'Mr. TU Yaning', 'Mr. XU Wei', 'R. Klews', 'G. Lewis']) {
    assert.match(md, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  assert.match(md, /## Attendees/)
  assert.doesNotMatch(md, /participant customer/i)
  const kept = withLetterheadHeaderMeta({ bodySource: 'original', originalBody: source, meta: {} })
  assert.equal(kept.originalBody, source)
})

test('an empty participants row does not drop the names above or below it', () => {
  const blocks = parseOriginalBody([
    '| To | Ada North |',
    '| --- | --- |',
    '| Company | Example Plant |',
    '| Industry | Paper |',
    '| Participants Customer | Function | Participants Herkules |',
    '| | | |',
    '| Mr. Lawrence LIM | Project Chief | R. Klews |',
    '| | | |',
    '| Mr. TU Yaning | Rollshop leader | G. Lewis |',
    '| | | |',
    '| Reason / Purpose of visit | Tech. discussion on grinders |',
  ].join('\n'))
  const attendees = blocks.find((block) => block.type === 'attendees')
  const meta = blocks.find((block) => block.type === 'meta')
  const customer = attendees.groups.find((group) => /customer/i.test(group.label))
  const herkules = attendees.groups.find((group) => /herkules/i.test(group.label))
  assert.deepEqual(customer.people, [
    'Mr. Lawrence LIM (Project Chief)',
    'Mr. TU Yaning (Rollshop leader)',
  ])
  assert.deepEqual(herkules.people, ['R. Klews', 'G. Lewis'])
  assert.equal(meta.fields.find((field) => field.key === 'reason').value, 'Tech. discussion on grinders')
})

test('one participants column lists whoever is present and invents no title', () => {
  const blocks = parseOriginalBody([
    '| Participants Customer |',
    '| --- |',
    '| |',
    '| Mr. Lawrence LIM |',
    '| Mr. XU Wei |',
  ].join('\n'))
  const attendees = blocks.find((block) => block.type === 'attendees')
  assert.deepEqual(attendees.groups, [{
    label: 'Customer',
    people: ['Mr. Lawrence LIM', 'Mr. XU Wei'],
  }])
})

test('a one-sided list shows that side only', () => {
  const blocks = parseOriginalBody([
    '| Participants Customer | Function | Participants Herkules |',
    '| --- | --- | --- |',
    '| | | |',
    '| | | R. Klews |',
    '| | | G. Lewis |',
  ].join('\n'))
  const attendees = blocks.find((block) => block.type === 'attendees')
  assert.deepEqual(attendees.groups, [{
    label: 'Herkules',
    people: ['R. Klews', 'G. Lewis'],
  }])
})

test('loose Chinese and mixed headers keep uneven names and skip a missing title', () => {
  const blocks = parseOriginalBody([
    '| 参 会 客户 | 职 务 | Participants   Herkules |',
    '| --- | --- | --- |',
    '| | | |',
    '| 张伟 | 设备经理 | Stefan Elze |',
    '| 李娜 | | G. Lewis |',
    '| 王强 | 采购 | |',
    '| | | |',
    '| Reason / Purpose of visit | 讨论磨床 | |',
  ].join('\n'))
  const attendees = blocks.find((block) => block.type === 'attendees')
  const meta = blocks.find((block) => block.type === 'meta')
  const customer = attendees.groups.find((group) => /客户/.test(group.label))
  const herkules = attendees.groups.find((group) => /herkules/i.test(group.label))
  assert.deepEqual(customer.people, [
    '张伟 (设备经理)',
    '李娜',
    '王强 (采购)',
  ])
  assert.deepEqual(herkules.people, ['Stefan Elze', 'G. Lewis'])
  assert.equal(meta.fields.find((field) => field.key === 'reason').value, '讨论磨床')
  assert.doesNotMatch(JSON.stringify(attendees), /职\s*务/)
})

test('a participants header is not swapped for meta when names sit outside the recognized columns', () => {
  const blocks = parseOriginalBody([
    '| To | Ada North |',
    '| --- | --- |',
    '| Company | Example Plant |',
    '| Industry | Paper |',
    '| Participants | Notes |',
    '| | Mr. Lawrence LIM |',
    '| Reason / Purpose of visit | Grinders |',
  ].join('\n'))
  const meta = blocks.find((block) => block.type === 'meta')
  const visible = blocks.find((block) => block.type === 'attendees') || blocks.find((block) => block.type === 'table')
  assert.equal(meta.fields.find((field) => field.key === 'reason').value, 'Grinders')
  assert.match(JSON.stringify(visible), /Mr\. Lawrence LIM/)
  assert.ok(blocks.some((block) => block.type === 'attendees' || block.type === 'table'))
})

const boldooBodyPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/app-jingui-boldoo-original.md')

test('the imported APP Jingui body keeps Boldoo on WaldrichSiegen and the customers on their side', () => {
  const source = readFileSync(boldooBodyPath, 'utf8')
  const blocks = parseOriginalBody(source)
  assert.equal(blocks[0].type, 'meta')
  assert.doesNotMatch(JSON.stringify(blocks), /Please select type of report/i)
  const meta = blocks.find((block) => block.type === 'meta')
  const attendees = blocks.find((block) => block.type === 'attendees')
  assert.ok(meta)
  assert.ok(attendees)
  const byKey = Object.fromEntries(meta.fields.map((field) => [field.key, field.value]))
  assert.equal(byKey.from, 'Boldoo Bao')
  assert.equal(byKey.dateOfVisit, 'Nov 26th, 2026')
  assert.match(byKey.company, /APP Guangxi Jingui/)
  assert.equal(byKey.reason, 'Technical exchange for new grinder project')
  const customer = attendees.groups.find((group) => /customer/i.test(group.label))
  const ours = attendees.groups.find((group) => /waldrich/i.test(group.label))
  assert.equal(ours.label, 'WaldrichSiegen')
  assert.deepEqual(customer.people, [
    'Mr. Xu Wei (Project engineer)',
    'Mr. Zhou Wan Nian (Rollshop equipment mgr.)',
  ])
  assert.deepEqual(ours.people, ['Boldoo Bao'])
  assert.doesNotMatch(JSON.stringify(customer), /Boldoo/)
  assert.doesNotMatch(JSON.stringify(ours), /Xu Wei|Zhou Wan Nian/)
  const todo = blocks.find((block) => block.type === 'table')
  assert.deepEqual(todo.rows[0], ['Keep contact', 'WRC', 'Dec'])
  assert.equal(blocks.some((block) => block.type === 'heading' && /recovered/i.test(block.text || '')), false)
  assert.equal(letterheadAuthorName(source), 'Boldoo Bao')
  const kept = withLetterheadHeaderMeta({ bodySource: 'original', originalBody: source, meta: {} })
  assert.equal(kept.originalBody, source)
})

test('a glued WaldrichSiegen cell still splits on the Function title between the two sides', () => {
  const blocks = parseOriginalBody([
    '| Participants Customer | Function | Participants WaldrichSiegen |',
    '| --- | --- | --- |',
    '| Mr. Xu Wei Project engineer Boldoo Bao | | |',
    '| Mr. Zhou Wan Nian Rollshop equipment mgr. | | |',
  ].join('\n'))
  const attendees = blocks.find((block) => block.type === 'attendees')
  const customer = attendees.groups.find((group) => /customer/i.test(group.label))
  const ours = attendees.groups.find((group) => /waldrich/i.test(group.label))
  assert.equal(ours.label, 'WaldrichSiegen')
  assert.deepEqual(customer.people, [
    'Mr. Xu Wei (Project engineer)',
    'Mr. Zhou Wan Nian (Rollshop equipment mgr.)',
  ])
  assert.deepEqual(ours.people, ['Boldoo Bao'])
})

test('a glued Herkules or HRC cell puts our side on that column, not the customer', () => {
  const herkules = parseOriginalBody([
    '| Participants Customer | Function | Participants Herkules |',
    '| --- | --- | --- |',
    '| Mr. Xu Wei Project engineer G. Lewis | | |',
    '| Mr. Zhou Wan Nian Rollshop leader | | |',
  ].join('\n')).find((block) => block.type === 'attendees')
  assert.deepEqual(herkules.groups.find((group) => /customer/i.test(group.label)).people, [
    'Mr. Xu Wei (Project engineer)',
    'Mr. Zhou Wan Nian (Rollshop leader)',
  ])
  assert.deepEqual(herkules.groups.find((group) => /herkules/i.test(group.label)).people, ['G. Lewis'])

  const hrc = parseOriginalBody([
    '| Customer | Function | Participants HRC |',
    '| --- | --- | --- |',
    '| 张伟 设备经理 Stefan Elze | | |',
  ].join('\n')).find((block) => block.type === 'attendees')
  assert.deepEqual(hrc.groups.find((group) => /customer/i.test(group.label)).people, ['张伟 (设备经理)'])
  assert.equal(hrc.groups.find((group) => /hrc/i.test(group.label)).label, 'HRC')
  assert.deepEqual(hrc.groups.find((group) => /hrc/i.test(group.label)).people, ['Stefan Elze'])
})

test('company headers without the word Participants still name our side, and a spaced Waldrich Siegen label keeps its space', () => {
  const blocks = parseOriginalBody([
    '| Customer | Function | Waldrich Siegen |',
    '| --- | --- | --- |',
    '| Mr. Xu Wei Project engineer Boldoo Bao | | |',
  ].join('\n'))
  const ours = blocks.find((block) => block.type === 'attendees').groups.find((group) => /waldrich/i.test(group.label))
  assert.equal(ours.label, 'Waldrich Siegen')
  assert.deepEqual(ours.people, ['Boldoo Bao'])

  const wrc = parseOriginalBody([
    '| Customer | Function | WRC |',
    '| --- | --- | --- |',
    '| Mr. Xu Wei Project engineer Boldoo Bao | | |',
  ].join('\n')).find((block) => block.type === 'attendees')
  assert.equal(wrc.groups.find((group) => group.label === 'WRC').people[0], 'Boldoo Bao')

  const herkules = parseOriginalBody([
    '| Customer | Function | HERKULES |',
    '| --- | --- | --- |',
    '| Mr. Xu Wei Project engineer Greg Lewis | | |',
  ].join('\n')).find((block) => block.type === 'attendees')
  assert.deepEqual(herkules.groups.find((group) => group.label === 'HERKULES').people, ['Greg Lewis'])
})

test('a well-formed participants table still keeps each side in its own column', () => {
  const blocks = parseOriginalBody([
    '| Participants Customer | Function | Participants WaldrichSiegen |',
    '| --- | --- | --- |',
    '| Mr. Xu Wei | Project engineer | Boldoo Bao |',
    '| Mr. Zhou Wan Nian | Rollshop equipment mgr. | |',
  ].join('\n'))
  const attendees = blocks.find((block) => block.type === 'attendees')
  assert.deepEqual(attendees.groups.find((group) => /customer/i.test(group.label)).people, [
    'Mr. Xu Wei (Project engineer)',
    'Mr. Zhou Wan Nian (Rollshop equipment mgr.)',
  ])
  assert.deepEqual(attendees.groups.find((group) => /waldrich/i.test(group.label)).people, ['Boldoo Bao'])
})

test('two customer names with no title stay on the customer side', () => {
  const blocks = parseOriginalBody([
    '| Participants Customer | Function | Participants WaldrichSiegen |',
    '| --- | --- | --- |',
    '| Mr. Xu Wei Mr. Zhou Wan Nian | | |',
  ].join('\n'))
  const attendees = blocks.find((block) => block.type === 'attendees')
  assert.deepEqual(attendees.groups, [{
    label: 'Customer',
    people: ['Mr. Xu Wei Mr. Zhou Wan Nian'],
  }])
})

test('a to-do cell that says WRC is not a participants column', () => {
  const blocks = parseOriginalBody([
    '| To do: | Responsible | Date |',
    '| --- | --- | --- |',
    '| Keep contact | WRC | Dec |',
  ].join('\n'))
  assert.equal(blocks.some((block) => block.type === 'attendees'), false)
  const table = blocks.find((block) => block.type === 'table')
  assert.match(JSON.stringify(table), /Keep contact/)
  assert.match(JSON.stringify(table), /WRC/)
})
