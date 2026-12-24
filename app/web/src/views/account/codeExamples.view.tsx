'use client';

// Code examples (Developer Mode, DM9, ENG-730): what people do most from code, in TypeScript, Python and Go on the SDKs
// this Silo serves, and with Silo's CLI (help/codeExamples.help.ts). One language for the page, kept in the URL;
// each example says what it reads from the environment, and copies as it is.

import { Badge } from '../../components/badge.component.tsx';
import { LinkButton } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { CODE_EXAMPLES, type ExampleLanguage } from '../../help/codeExamples.help.ts';
import styles from './apiExplorer.view.module.css';

const LANGUAGES: readonly TabDef<ExampleLanguage>[] = [
  { id: 'typescript', label: 'TypeScript' }, { id: 'python', label: 'Python' }, { id: 'go', label: 'Go' }, { id: 'cli', label: 'Silo CLI' },
];

const SETUP: Readonly<Record<ExampleLanguage, string>> = {
  typescript: 'Put silo.ts (Developer, SDKs, TypeScript) beside the file and run it with Node 24 or later (node example.ts), or compile it as part of your project.',
  python: 'Put the silo folder (Developer, SDKs, Python) beside the file and run it with Python 3.9 or later.',
  go: 'Add the SDK (Developer, SDKs, Go) to your module: go mod edit -replace silohq.io/sdk/silo=./silo-sdk-go-1.0.0, then go run .',
  cli: 'Sign in once with silo login and this Silo\'s address (Developer, Silo CLI). In CI, set SILO_URL, SILO_CLIENT_ID and SILO_CLIENT_SECRET instead.',
};

/** /account/code-examples/: code for what people do most, to copy. */
export function CodeExamples() {
  const [language, setLanguage] = useTab(LANGUAGES, 'lang');
  return (
    <Page title="Code examples" width="full"
      description="Code for what people do most, on the SDKs and CLI this Silo serves. Each runs as the credential it is given, doing only what its person may do."
      actions={<><LinkButton href="/account/developer-docs/" icon="help">Docs</LinkButton><LinkButton href="/account/api-explorer/" icon="search">API explorer</LinkButton><LinkButton href="/account/developer/" icon="key">Credentials, SDKs and CLI</LinkButton></>}>
      <div className={styles.examplesBar}>
        <Tabs tabs={LANGUAGES} current={language} onChange={setLanguage} label="Language" group="examples" />
        <p className={styles.note}>{SETUP[language]} Each needs SILO_CLIENT_ID and SILO_CLIENT_SECRET: a developer credential&apos;s, from Developer, Credentials.</p>
      </div>
      <TabPanel id={language} group="examples">
        {CODE_EXAMPLES.map((example) => (
          <Section key={example.id} title={example.title} description={example.what}>
            {example.needs.length > 0 ? (
              <p className={styles.needs}>
                <span>It reads</span>
                {example.needs.map((n) => <Badge key={n} tone="neutral">{n}</Badge>)}
              </p>
            ) : null}
            <div className={styles.codeBox}>
              <pre className={styles.code} aria-label={`${example.title}: ${LANGUAGES.find((l) => l.id === language)!.label}`}>{example.code[language]}</pre>
              <div className={styles.copy}><CopyButton value={example.code[language]} label="Copy the code" /></div>
            </div>
          </Section>
        ))}
      </TabPanel>
    </Page>
  );
}
