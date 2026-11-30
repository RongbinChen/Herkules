import test from 'node:test'
import assert from 'node:assert/strict'
import {
  displayablePhotos,
  embedInlinePhotos,
  leftoverPhotos,
  originalCaptionText,
  originalCaptionsFromMarkdown,
  renderOriginalBodyMarkdown,
  splitTextWithPhotos,
} from '../../shared/inlineBodyPhotos.js'
import { isPlaceholderOnlyLine, parseOriginalBody } from '../../shared/originalBodyBlocks.js'
import { reportToMarkdown } from '../src/services/visitReportExport.js'

const BODY = [
  'Two SNK machines installed nearby one machine with same dimension.',
  '',
  'One machine is down for repairing work.',
  '',
  '[] []',
  '',
  '[]',
  '',
  'The table and drive system were completed dismantled.',
  '',
  'They ordered tailor-made attachment as follows:',
  '',
  '[]',
  '',
  'The table drive problem obviously interrupted business.',
].join('\n')

const captions = [
  'SNK HF 12 M machine working on a workpiece',
  'Dismantled SNK machine tables and drive system',
  'Worn worm rack components of an SNK machine',
  'An SNK machine undergoing repair, with its table and drive',
]

const photos = captions.map((caption, index) => ({
  storedName: `image${index + 1}.png`,
  kind: 'image',
  name: `image${index + 1}.png`,
  caption,
  markdownPath: `photo-${index + 1}.jpg`,
}))

test('placeholder-only lines stay their own paragraphs and are not joined with prose', () => {
  const blocks = parseOriginalBody([
    'One machine is down for repairing work.',
    '[] []',
    '[]',
    'The table and drive system were completed dismantled.',
  ].join('\n'))
  assert.deepEqual(blocks.map((block) => block.text), [
    'One machine is down for repairing work.',
    '[] []',
    '[]',
    'The table and drive system were completed dismantled.',
  ])
  assert.equal(isPlaceholderOnlyLine('[] []'), true)
  assert.equal(isPlaceholderOnlyLine('[]'), true)
  assert.equal(isPlaceholderOnlyLine('See [] here'), false)
  assert.equal(isPlaceholderOnlyLine('[](http://example.com)'), false)
  assert.equal(isPlaceholderOnlyLine('![](photo.jpg)'), false)
})

test('photos are assigned to [] marks in document order, including two on one line', () => {
  const { blocks, leftoverPhotos: leftover } = embedInlinePhotos(parseOriginalBody(BODY), photos)
  assert.equal(leftover.length, 0)

  const rows = blocks.filter((block) => block.type === 'photos')
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0].photos.map((photo) => photo.caption), [captions[0], captions[1]])
  assert.deepEqual(rows[1].photos.map((photo) => photo.caption), [captions[2]])
  assert.deepEqual(rows[2].photos.map((photo) => photo.caption), [captions[3]])

  const prose = blocks.filter((block) => block.type === 'paragraph').map((block) => block.text)
  assert.ok(prose.includes('Two SNK machines installed nearby one machine with same dimension.'))
  assert.ok(prose.includes('One machine is down for repairing work.'))
  assert.ok(prose.includes('They ordered tailor-made attachment as follows:'))
  assert.equal(prose.some((text) => String(text).includes('[]')), false)
})

test('photos already used inline are omitted from the leftover gallery, and extra photos stay there', () => {
  const extra = { storedName: 'extra.png', kind: 'image', caption: 'A fifth shop-floor photo', markdownPath: 'photo-5.jpg' }
  const leftover = leftoverPhotos(BODY, [...photos, extra])
  assert.deepEqual(leftover.map((photo) => photo.storedName), ['extra.png'])
  assert.deepEqual(leftoverPhotos(BODY, photos).map((photo) => photo.storedName), [])
})

test('document attachments are skipped, leftover brackets are dropped, and markdown links are left alone', () => {
  assert.deepEqual(
    displayablePhotos([
      { storedName: 'doc.docx', kind: 'document', caption: 'Original Word file' },
      photos[0],
    ]).map((photo) => photo.storedName),
    ['image1.png'],
  )

  const { blocks } = embedInlinePhotos(parseOriginalBody('Before\n\n[] []\n\nAfter'), [photos[0]])
  const photoBlocks = blocks.filter((block) => block.type === 'photos')
  assert.equal(photoBlocks.length, 1)
  assert.equal(photoBlocks[0].photos.length, 1)
  assert.equal(JSON.stringify(blocks).includes('[]'), false)

  const mixed = splitTextWithPhotos('See ![](photo.jpg) and [](http://example.com) then [] done', [photos[0]])
  assert.equal(mixed.filter((part) => part.type === 'photo').length, 1)
  assert.equal(mixed.find((part) => part.type === 'photo').photo.storedName, 'image1.png')
  const text = mixed.filter((part) => part.type === 'text').map((part) => part.text).join('')
  assert.match(text, /!\[\]\(photo\.jpg\)/)
  assert.match(text, /\[\]\(http:\/\/example.com\)/)
  assert.doesNotMatch(text, /then\s+\[\]\s+done/)
})

test('export places inlined photos at the leftover marks and keeps unused photos at the end', () => {
  const md = reportToMarkdown({
    title: 'Shop visit',
    summary: 'A separate summary.',
    content: { bodySource: 'original', originalBody: BODY, needs: 'This rewritten section must not appear' },
  }, { photos })

  const first = md.indexOf(`![${captions[0]}](photo-1.jpg){width=14cm}`)
  const second = md.indexOf(`![${captions[1]}](photo-2.jpg){width=14cm}`)
  const third = md.indexOf(`![${captions[2]}](photo-3.jpg){width=14cm}`)
  const fourth = md.indexOf(`![${captions[3]}](photo-4.jpg){width=14cm}`)
  const afterRepair = md.indexOf('One machine is down for repairing work.')
  const afterTable = md.indexOf('The table and drive system were completed dismantled.')
  const afterAttachment = md.indexOf('They ordered tailor-made attachment as follows:')
  const closing = md.indexOf('The table drive problem obviously interrupted business.')

  assert.ok(afterRepair > md.indexOf('## Summary'))
  assert.ok(first > afterRepair)
  assert.ok(second > first)
  assert.ok(afterTable > second)
  assert.ok(third > second)
  assert.ok(third < afterTable)
  assert.ok(fourth > afterAttachment)
  assert.ok(closing > fourth)
  assert.equal(md.includes('## Report photos'), false)
  assert.doesNotMatch(md, /(?:^|\n)\[\](?:\s|\[\]|\n|$)/)
  assert.doesNotMatch(md, /This rewritten section must not appear/)

  const withExtra = reportToMarkdown({
    title: 'Shop visit',
    content: { bodySource: 'original', originalBody: BODY },
  }, { photos: [...photos, { storedName: 'extra.png', kind: 'image', caption: 'A fifth shop-floor photo', markdownPath: 'photo-5.jpg' }] })
  const galleryAt = withExtra.indexOf('## Report photos')
  assert.ok(galleryAt > closing)
  assert.ok(withExtra.indexOf('![A fifth shop-floor photo](photo-5.jpg){width=14cm}') > galleryAt)
  assert.ok(withExtra.indexOf(`![${captions[0]}](photo-1.jpg)`) < galleryAt)
  assert.equal((withExtra.match(/## Report photos/g) || []).length, 1)

  const { markdown } = renderOriginalBodyMarkdown('Plain paragraph with no marks.', photos)
  assert.match(markdown, /Plain paragraph with no marks/)
  assert.doesNotMatch(markdown, /!\[/)
})

const WUXI_BODY = [
  'Feedback on WALDRICH COBURG TAURUS:',
  '',
  'He generally handles machine-related issues by himself/3^rd^ party.',
  '',
  '![](media/image1.png){width="6.495833333333334in" height="3.934722222222222in"}',
  '',
  '*Taurus machine installed in a temperature control room*',
  '',
  'The installation container is still on the customer\'s premises, as shown in the photo below.',
  '',
  '![](media/image2.jpg){width="3.8in" height="2.848886701662292in"}',
  '',
  '*WALDRICH COBURG installation container remaining on site.*',
  '',
  '![](media/image3.png){width="4.25in" height="2.5in"}',
  '',
  'Production continued on the next shift.',
].join('\n')

const wuxiPhotos = [
  { storedName: 'a.png', kind: 'image', name: 'image1.png', caption: 'The Taurus machine is installed in a temperature-controlled room.', markdownPath: 'photo-1.jpg' },
  { storedName: 'b.jpg', kind: 'image', name: 'image2.jpg', caption: 'The WALDRICH COBURG installation container remains on site.', markdownPath: 'photo-2.jpg' },
  { storedName: 'c.png', kind: 'image', name: 'image3.png', caption: 'A spindle housing waiting for inspection.', markdownPath: 'photo-3.jpg' },
]

test('pandoc media image marks drop a duplicate italic caption and note a photo that has none', () => {
  const source = WUXI_BODY
  const content = { bodySource: 'original', originalBody: source }
  const md = reportToMarkdown({
    title: 'Wuxi visit',
    content,
  }, { photos: wuxiPhotos })
  assert.equal(content.originalBody, source)

  const body = md.split('## Report photos')[0]
  assert.doesNotMatch(body, /!\[\]\(media\//)
  assert.doesNotMatch(body, /\{width=/)
  assert.doesNotMatch(body, /media\/image1\.png/)
  assert.doesNotMatch(body, /media\/image2\.jpg/)
  assert.doesNotMatch(body, /6\.495833333333334in/)
  assert.doesNotMatch(body, /2\.848886701662292in/)
  assert.doesNotMatch(body, /Taurus machine installed in a temperature control room/)
  assert.doesNotMatch(body, /WALDRICH COBURG installation container remaining on site/)
  assert.doesNotMatch(body, /See the photo below: The Taurus machine/)
  assert.doesNotMatch(body, /See the photo below: The WALDRICH COBURG/)
  assert.match(body, /See the photo below: A spindle housing waiting for inspection\./)
  assert.match(body, /as shown in the photo below/)
  assert.match(body, /Production continued on the next shift/)
  assert.ok(body.indexOf('See the photo below: A spindle housing waiting for inspection.') < body.indexOf('Production continued on the next shift.'))
  assert.ok(body.indexOf('as shown in the photo below') < body.indexOf('See the photo below: A spindle housing'))
  // Word export keeps pandoc superscript markers so the converter can raise them.
  assert.match(body, /himself\/3\^rd\^ party/)

  const gallery = md.slice(md.indexOf('## Report photos'))
  assert.match(gallery, /!\[The Taurus machine is installed in a temperature-controlled room\.\]\(photo-1\.jpg\)\{width=14cm\}/)
  assert.match(gallery, /!\[The WALDRICH COBURG installation container remains on site\.\]\(photo-2\.jpg\)\{width=14cm\}/)
  assert.match(gallery, /!\[A spindle housing waiting for inspection\.\]\(photo-3\.jpg\)\{width=14cm\}/)
  assert.deepEqual(leftoverPhotos(source, wuxiPhotos).map((photo) => photo.storedName), ['a.png', 'b.jpg', 'c.png'])

  // The stored parse still contains the mark and the italic caption.
  const stored = parseOriginalBody(source).map((block) => block.text || '').join('\n')
  assert.match(stored, /media\/image1\.png/)
  assert.match(stored, /Taurus machine installed in a temperature control room/)
  assert.match(stored, /remaining on site/)
})

test('media image variants: quotes, missing attributes, alt text, joined captions, and gallery matching', () => {
  const singleQuotes = [
    '![](media/image1.png){width=\'6.495833333333334in\' height=\'3.934722222222222in\'}',
    '',
    '*Taurus machine installed in a temperature control room*',
  ].join('\n')
  const quoted = renderOriginalBodyMarkdown(singleQuotes, wuxiPhotos).markdown
  assert.doesNotMatch(quoted, /media\/image|\{width=|!\[\]/)
  assert.doesNotMatch(quoted, /Taurus machine installed in a temperature control room/)
  assert.doesNotMatch(quoted, /See the photo below/)

  const joined = renderOriginalBodyMarkdown([
    '![](media/image1.png){width="6.495833333333334in" height="3.934722222222222in"}',
    '*Taurus machine installed in a temperature control room*',
  ].join('\n'), wuxiPhotos).markdown
  assert.doesNotMatch(joined, /media\/image|\{width=/)
  assert.doesNotMatch(joined, /Taurus machine installed in a temperature control room/)
  assert.doesNotMatch(joined, /See the photo below/)

  const bare = renderOriginalBodyMarkdown('![](media/image2.jpg)\n\nAfter the visit.', [wuxiPhotos[1]]).markdown
  assert.match(bare, /See the photo below: The WALDRICH COBURG installation container remains on site\./)
  assert.match(bare, /After the visit\./)
  assert.doesNotMatch(bare, /!\[\]\(media/)

  const unquoted = renderOriginalBodyMarkdown(
    '![](media/image2.jpg){width=3.8in height=2.848886701662292in}',
    [wuxiPhotos[1]],
  ).markdown
  assert.match(unquoted, /See the photo below: The WALDRICH COBURG installation container remains on site\./)
  assert.doesNotMatch(unquoted, /2\.848886701662292in/)

  const altOnly = renderOriginalBodyMarkdown('![Shop overview](media/image9.png){width="4in" height="3in"}', []).markdown
  assert.equal(altOnly.trim(), '*See the photo below: Shop overview.*')

  const noMatch = renderOriginalBodyMarkdown('![](media/image8.png)', []).markdown
  assert.equal(noMatch.trim(), '*See the photo below.*')

  const byName = renderOriginalBodyMarkdown('![](media/image1.png){width="1in" height="1in"}', [
    { storedName: 's2.jpg', name: 'image2.jpg', caption: 'Named second', markdownPath: 'p2.jpg' },
    { storedName: 's1.png', name: 'image1.png', caption: 'Named first', markdownPath: 'p1.jpg' },
  ]).markdown
  assert.match(byName, /See the photo below: Named first\./)
  assert.doesNotMatch(byName, /Named second/)

  const byIndex = renderOriginalBodyMarkdown('![](media/image2.jpg){width="3.8in" height="2.8in"}', [
    { storedName: 'u1.png', name: 'u1.png', caption: 'First gallery photo', markdownPath: 'p1.jpg' },
    { storedName: 'u2.jpg', name: 'u2.jpg', caption: 'Second gallery photo', markdownPath: 'p2.jpg' },
  ]).markdown
  assert.match(byIndex, /See the photo below: Second gallery photo\./)

  const withDocument = renderOriginalBodyMarkdown('![](media/image1.png)', [
    { storedName: 'orig.docx', kind: 'document', name: 'original.docx' },
    { storedName: 'only.png', name: 'uuid-photo.png', caption: 'The only report photo', markdownPath: 'p1.jpg' },
  ]).markdown
  assert.match(withDocument, /See the photo below: The only report photo\./)

  const zh = renderOriginalBodyMarkdown([
    '车间正在加工精密零件。',
    '',
    '![](media/image1.png){width="6.495833333333334in" height="3.934722222222222in"}',
  ].join('\n'), [
    { storedName: 'z.png', name: 'image1.png', caption: '主轴箱待检', markdownPath: 'z.jpg' },
  ]).markdown
  assert.match(zh, /见下方照片：主轴箱待检。/)
  assert.doesNotMatch(zh, /主轴箱待检\./)
  assert.doesNotMatch(zh, /See the photo below|media\/image|\{width=/)

  const mixed = embedInlinePhotos(parseOriginalBody([
    '[]',
    '',
    '![](media/image2.jpg){width="3.8in" height="2.848886701662292in"}',
  ].join('\n')), wuxiPhotos.slice(0, 2))
  assert.equal(mixed.blocks.some((block) => block.type === 'photos'), true)
  assert.equal(mixed.blocks.some((block) => block.photoNote && /remains on site/.test(block.text)), true)
  assert.deepEqual(mixed.leftoverPhotos.map((photo) => photo.name), ['image2.jpg'])
  assert.equal(JSON.stringify(mixed.blocks).includes('media/image'), false)

  const unrelated = embedInlinePhotos(parseOriginalBody('See ![](photo.jpg) in the annex.'), wuxiPhotos)
  assert.match(unrelated.blocks.map((block) => block.text).join('\n'), /!\[\]\(photo\.jpg\)/)
})

test('an italic sentence that is not a photo caption stays, and a Word label under the mark does not', () => {
  const source = [
    '*Mr. Zhang remains very satisfied with the machine itself.*',
    '',
    'He generally handles machine-related issues by himself/3^rd^ party.',
    '',
    '![](media/image1.png){width="6.495833333333334in" height="3.934722222222222in"}',
    '',
    '*North wall of the assembly hall*',
    '',
    'The customer *still wants the earlier quotation* discussed before December.',
    '',
    '![](media/image2.jpg){width="3.8in" height="2.848886701662292in"}',
    '',
    '*The earlier quotation is still the one the customer wants to discuss.*',
    '',
    '![](media/image3.png){width="4.25in" height="2.5in"}',
    '',
    '*Next visit:*',
    '',
    'December.',
  ].join('\n')
  const photos = [
    { storedName: 'a.png', kind: 'image', name: 'image1.png', caption: 'The Taurus machine is installed in a temperature-controlled room.', markdownPath: 'photo-1.jpg' },
    { storedName: 'b.jpg', kind: 'image', name: 'image2.jpg', caption: 'The WALDRICH COBURG installation container remains on site.', markdownPath: 'photo-2.jpg' },
    { storedName: 'c.png', kind: 'image', name: 'image3.png', caption: 'A spindle housing waiting for inspection.', markdownPath: 'photo-3.jpg' },
  ]
  const content = { bodySource: 'original', originalBody: source }
  const md = reportToMarkdown({ title: 'Wuxi visit', content }, { photos })
  assert.equal(content.originalBody, source)

  const body = md.split('## Report photos')[0]
  assert.match(body, /\*Mr\. Zhang remains very satisfied with the machine itself\.\*/)
  assert.match(body, /The customer \*still wants the earlier quotation\* discussed before December\./)
  assert.match(body, /\*The earlier quotation is still the one the customer wants to discuss\.\*/)
  assert.match(body, /\*Next visit:\*/)
  assert.match(body, /December\./)
  assert.doesNotMatch(body, /North wall of the assembly hall/)
  assert.doesNotMatch(body, /See the photo below: The Taurus machine/)
  assert.doesNotMatch(body, /See the photo below: The WALDRICH COBURG/)
  assert.match(body, /See the photo below: A spindle housing waiting for inspection\./)
  assert.doesNotMatch(body, /media\/image|\{width=/)
  assert.match(body, /3\^rd\^/)

  const gallery = md.slice(md.indexOf('## Report photos'))
  assert.match(gallery, /temperature-controlled room/)
  assert.match(gallery, /remains on site/)
  assert.match(gallery, /spindle housing waiting for inspection/)
})

const MILLING = 'milling carriage recently painted with orange, as a standard request of Dongfang'
const GANTRY = 'One gantry type milling machine with 5x18m table, from Wuhan Heavy'

test('a Word caption under a photo is the parenthetical or italic line, not nearby prose', () => {
  assert.equal(originalCaptionText(`*(${MILLING})*`), MILLING)
  assert.equal(originalCaptionText(`(${GANTRY})`), GANTRY)
  assert.equal(originalCaptionText('（龙门铣，来自武汉重工）'), '龙门铣，来自武汉重工')
  assert.equal(originalCaptionText('*North wall of the assembly hall*'), 'North wall of the assembly hall')
  assert.equal(originalCaptionText('*The earlier quotation is still the one the customer wants to discuss.*'), '')
  assert.equal(originalCaptionText('*Next visit:*'), '')
  assert.equal(originalCaptionText('The bed was open for inspection.'), '')
  assert.equal(originalCaptionText('See the note (11.0396) and the rail type (table or gantry movement).'), '')
  assert.equal(originalCaptionText('(this parenthetical) (and another)'), '')

  const body = [
    'This is refernce visit on our machine requested by COSCO Yangzhou project team. (11.0396). The rail type (table or gantry movement) is still open.',
    '',
    '![](media/image1.png){width="6.495833333333334in" height="3.934722222222222in"}',
    '',
    `*(${MILLING})*`,
    '',
    'Visits of several other machines in the shop: deep hole drilling machine from VARINELLI.',
    '',
    '![](media/image2.png){width="6.2in" height="4.1in"}',
    '',
    `(${GANTRY})`,
    '',
    '![](media/image3.png){width="6in" height="4in"}',
    '',
    'The bed was open for inspection.',
    '',
    '![](media/image4.png){width="5in" height="3in"}',
    '',
    '*North wall of the assembly hall*',
    '',
    '![](media/image5.png){width="5in" height="3in"}',
    '',
    '*The earlier quotation is still the one the customer wants to discuss.*',
  ].join('\n')
  const captions = originalCaptionsFromMarkdown(body)
  assert.equal(captions.get('image1.png'), MILLING)
  assert.equal(captions.get('image2.png'), GANTRY)
  assert.equal(captions.has('image3.png'), false)
  assert.equal(captions.get('image4.png'), 'North wall of the assembly hall')
  assert.equal(captions.has('image5.png'), false)
  assert.equal(captions.has('image9.png'), false)

  const joined = originalCaptionsFromMarkdown([
    '![](media/image1.png){width="6in" height="4in"}',
    `*(${MILLING})*`,
  ].join('\n'))
  assert.equal(joined.get('image1.png'), MILLING)
})

test('gallery captions taken from Word lines are not repeated in the body', () => {
  const source = [
    'Reference visit for the Yangzhou machines. (11.0396).',
    '',
    '![](media/image1.png){width="6.495833333333334in" height="3.934722222222222in"}',
    '',
    `*(${MILLING})*`,
    '',
    'Visits of several other machines in the shop.',
    '',
    '![](media/image2.png){width="6.2in" height="4.1in"}',
    '',
    `(One gantry type milling machine with 5×18m table, from Wuhan Heavy)`,
    '',
    '![](media/image3.png){width="6in" height="4in"}',
    '',
    'The bed was open for inspection.',
    '',
    '![](media/image5.png){width="5in" height="3in"}',
    '',
    '*The earlier quotation is still the one the customer wants to discuss.*',
  ].join('\n')
  const photos = [
    { storedName: 'a.png', kind: 'image', name: 'image1.png', caption: MILLING, markdownPath: 'photo-1.jpg' },
    { storedName: 'b.png', kind: 'image', name: 'image2.png', caption: GANTRY, markdownPath: 'photo-2.jpg' },
    { storedName: 'c.png', kind: 'image', name: 'image3.png', caption: 'A floor boring machine at work', markdownPath: 'photo-3.jpg' },
    { storedName: 'e.png', kind: 'image', name: 'image5.png', caption: 'A spindle housing waiting for inspection.', markdownPath: 'photo-5.jpg' },
  ]
  const content = { bodySource: 'original', originalBody: source }
  const md = reportToMarkdown({ title: 'Dongfang visit', content }, { photos })
  assert.equal(content.originalBody, source)

  const body = md.split('## Report photos')[0]
  assert.doesNotMatch(body, /!\[\]\(media\/|\{width=/)
  assert.doesNotMatch(body, /milling carriage recently painted/)
  assert.doesNotMatch(body, /One gantry type milling machine/)
  assert.doesNotMatch(body, /5×18m|5x18m/)
  assert.doesNotMatch(body, /See the photo below: milling carriage/)
  assert.doesNotMatch(body, /See the photo below: One gantry/)
  assert.match(body, /\(11\.0396\)/)
  assert.match(body, /Visits of several other machines in the shop/)
  assert.match(body, /The bed was open for inspection/)
  assert.match(body, /See the photo below: A floor boring machine at work\./)
  assert.match(body, /\*The earlier quotation is still the one the customer wants to discuss\.\*/)
  assert.doesNotMatch(body, /See the photo below: The earlier quotation/)

  const gallery = md.slice(md.indexOf('## Report photos'))
  assert.match(gallery, new RegExp(MILLING.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(gallery, /5x18m table, from Wuhan Heavy/)
  assert.match(gallery, /A floor boring machine at work/)
  assert.equal(source.includes('5×18m'), true)
})

test('a parenthetical caption stays in the body when the gallery caption is a different draft', () => {
  const source = [
    '![](media/image1.png){width="6in" height="4in"}',
    '',
    `(${MILLING})`,
  ].join('\n')
  const photos = [
    { storedName: 'a.png', kind: 'image', name: 'image1.png', caption: 'An orange machine part on the shop floor', markdownPath: 'photo-1.jpg' },
  ]
  const md = reportToMarkdown({ title: 'Saved visit', content: { bodySource: 'original', originalBody: source } }, { photos })
  const body = md.split('## Report photos')[0]
  assert.match(body, new RegExp(MILLING.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(body, /See the photo below: An orange machine part on the shop floor\./)
  assert.doesNotMatch(body, /media\/image/)
})
