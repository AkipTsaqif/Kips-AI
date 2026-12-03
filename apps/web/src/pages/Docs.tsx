import { useState } from 'react';
import { docSections, type DocSection } from '../docs/content.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Button, CopyButton, Notice, PageHeader } from '../ui/index.js';

const resolve = (text: string) => text.replaceAll('{{BASE_URL}}', location.origin);

function inline(text: string) {
  return resolve(text).split(/(`[^`]+`)/g).map((part, index) => part.startsWith('`') && part.endsWith('`')
    ? <code key={index} className="break-words rounded bg-muted px-1">{part.slice(1, -1)}</code> : part);
}

function Examples({ examples }: { examples: NonNullable<DocSection['code']> }) {
  const [selected, setSelected] = useState(0);
  const example = examples[selected];
  const code = resolve(example.code);
  return <div className="min-w-0 space-y-2 rounded-md border p-3">
    <div role="group" aria-label="Code language" className="flex flex-wrap gap-1">
      {examples.map((item, index) => <Button key={index} type="button" size="sm" variant={selected === index ? 'primary' : 'outline'} aria-pressed={selected === index} onClick={() => setSelected(index)}>{item.language} {examples.filter(other => other.language === item.language).length > 1 ? item.label : ''}</Button>)}
    </div>
    <pre className="max-h-80 max-w-full overflow-auto rounded-md bg-muted p-3 text-xs leading-5"><code>{code}</code></pre>
    <CopyButton value={code} label="Copy code" />
  </div>;
}

function Section({ section }: { section: DocSection }) {
  return <section id={section.id} className="min-w-0 scroll-mt-4 space-y-4">
    <h2 className="text-xl font-bold">{section.title}</h2>
    {section.body.split(/\n\s*\n/).map((block, index) => {
      if (/^\{\{CODE_\d+\}\}$/.test(block.trim())) return null;
      if (block.startsWith('### ')) return <h3 key={index} className="text-lg font-bold">{inline(block.slice(4))}</h3>;
      const lines = block.split('\n');
      if (lines.every(line => line.startsWith('- '))) return <ul key={index} className="list-disc space-y-1 pl-6">{lines.map((line, i) => <li key={i}>{inline(line.slice(2))}</li>)}</ul>;
      return <p key={index} className="whitespace-pre-line break-words">{inline(block)}</p>;
    })}
    {section.code && section.code.length > 0 && <Examples examples={section.code} />}
  </section>;
}

export function Docs({ checking, error }: VerifiedPortal) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const sections = docSections.filter(section => resolve([section.title, section.body, ...(section.code ?? []).flatMap(item => [item.language, item.code])].join(' ')).toLowerCase().includes(query));
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Docs" description="Guides and reference for the Kips API." />
      {error && <Notice variant="error">{error}</Notice>}
      <div className="grid min-w-0 gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="Table of contents" className="min-w-0 md:sticky md:top-4 md:self-start">
          <label htmlFor="docs-search" className="block text-sm font-bold">Search docs</label>
          <input id="docs-search" type="search" value={search} onChange={event => setSearch(event.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          <div className="mt-4 hidden space-y-2 md:block">{sections.map(section => <a className="block text-sm underline" key={section.id} href={`#${section.id}`}>{section.title}</a>)}</div>
          <label htmlFor="docs-toc" className="mt-4 block text-sm font-bold md:hidden">Jump to section</label>
          <select id="docs-toc" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm md:hidden" value="" onChange={event => { document.getElementById(event.target.value)?.scrollIntoView(); }}>
            <option value="">Choose a section</option>{sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}
          </select>
        </nav>
        <div className="min-w-0 space-y-10">{sections.length ? sections.map(section => <Section key={section.id} section={section} />) : <p>No sections match your search.</p>}</div>
      </div>
    </div>
  </main>;
}
