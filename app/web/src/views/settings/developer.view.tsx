'use client';

// D425: using Silo from code or an AI agent, as an API client. The typed SDK (silo.ts) is generated for the model as the
// person downloading it may see it; it holds the client's id and secret and exchanges them for short sessions itself.
// An agent (Claude Desktop, Claude Code) runs it as a local MCP server, or connects to /api/mcp with a session. Either
// way it acts as the client with the roles it holds: what it may not see is left out, and an Action is a proposal people
// approve.

import { useState } from 'react';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import styles from './settings.view.module.css';

/** The configuration an MCP client (Claude Desktop, Claude Code) reads, for this client, its secret left for the person to paste. */
export function mcpConfig(clientId: string): string {
  return JSON.stringify({
    mcpServers: {
      silo: { command: 'node', args: ['/path/to/silo.ts', 'mcp'], env: { SILO_CLIENT_ID: clientId, SILO_CLIENT_SECRET: 'its secret, shown when it was made' } },
    },
  }, null, 2);
}

export function DeveloperUse({ client, onClose }: { client: { id: string; name: string }; onClose: () => void }) {
  const say = useToast();
  const [downloading, setDownloading] = useState(false);
  const [failed, setFailed] = useState<Error | undefined>();
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const config = mcpConfig(client.id);

  const download = async () => {
    setDownloading(true);
    setFailed(undefined);
    try {
      const res = await fetch('/api/v1/developer/typescript-sdk', { credentials: 'same-origin' });
      if (!res.ok) {
        const body = await res.json().catch(() => undefined) as { error?: { message?: string } } | undefined;
        throw new Error(body?.error?.message ?? `Silo could not make it (${res.status})`);
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = 'silo.ts';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      say('Saved silo.ts: typed to the model as you see it now');
    } catch (error) {
      setFailed(error as Error);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={`Use ${client.name} from code or an AI agent`} size="lg"
      description="Code and AI agents reach Silo as this API client, with the roles it holds: they see only what it may, and an Action they propose waits for people to approve it.">
      <div className={styles.stack}>
        <section aria-labelledby="sdk-title">
          <h3 id="sdk-title">1. Download the TypeScript SDK</h3>
          <p>One file, silo.ts, typed to your model: its object types and properties, links, Actions and metrics. It signs in as the client and
            keeps its session going. Download it again when the model changes.</p>
          <Button variant="primary" icon="download" pending={downloading} onClick={() => void download()}>Download silo.ts</Button>
          {failed !== undefined ? <ErrorMessage error={failed} /> : null}
          <pre className={styles.codeBlock}>{`import { Silo } from './silo.ts';
const silo = new Silo({ clientId: '${client.id}', clientSecret: process.env.SILO_CLIENT_SECRET! });
const suppliers = await silo.objects('supplier', { select: ['name'] });`}</pre>
        </section>
        <section aria-labelledby="agent-title">
          <h3 id="agent-title">2. Connect an AI agent</h3>
          <p>For Claude Desktop or Claude Code, add Silo as an MCP server with this configuration: it runs silo.ts (Node.js 22.18 or later) and asks Silo
            for each answer as the client. Paste the client&apos;s secret where it says so.</p>
          <pre className={styles.codeBlock} aria-label="MCP configuration">{config}</pre>
          <CopyButton value={config} label="Copy the configuration" />
          <p className={styles.muted}>An agent that holds its own session can connect directly instead: POST to {origin}/api/mcp with a bearer access session from
            POST {origin}/api/v1/api-clients/sessions (each lasts fifteen minutes).</p>
        </section>
        <FormActions><Button onClick={onClose}>Done</Button></FormActions>
      </div>
    </Dialog>
  );
}
