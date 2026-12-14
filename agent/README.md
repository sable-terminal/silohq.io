# Silo Agent

The Silo Agent (spec chapter 10) is one static binary that the customer runs inside their own network. It connects outbound only, to `agent.<cell>` on TCP 443 over TLS 1.3 with its own client certificate. It holds one HTTP/2 tunnel that carries work from the cell, and listens on nothing but a loopback health endpoint.

It is written in Go, decided on 2026-11-16 (this settles spec 10.1's open decision).

## Build

```
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.Version=1.2.3 -X main.ReleaseKeys=<keys>" -o silo-agent ./cmd/silo-agent
GOOS=linux GOARCH=arm64 ...    GOOS=windows GOARCH=amd64 ...
```

`ReleaseKeys` are the Silo release public keys the agent trusts for its own updates: base64 SubjectPublicKeyInfo DER, comma separated (more than one while a key is rotated). A build without them takes no update.

The binary is about 11 MB and has no runtime dependencies. Release builds are reproducible and signed through Fleet. The build puts each platform's binary into fleet-control's artefact store (`npm run fleet:agent-binary -- <binary>` in `app/server`, which prints the digest the release manifest names) before the release is registered.

## Run

1. In Silo, someone with `agent.enrol` creates a pool and issues an enrolment token (single use, valid for 24 hours).
2. Write the configuration file. Make it readable by the agent's user alone (`chmod 600`), because it may hold logins:

   ```json
   {
     "endpoint": "agent.uk-lon-1.silohq.io:443",
     "stateDir": "/var/lib/silo-agent",
     "name": "plant-a",
     "proxy": "http://proxy.corp:3128",
     "targets": ["db.corp.example", "*.plant.corp.example", "10.20.0.0/16"],
     "fileRoots": ["/mnt/exports"],
     "connections": {
       "<connection id>": { "dsnFile": "/etc/silo-agent/erp.dsn", "replicationDsnFile": "/etc/silo-agent/erp-replication.dsn" },
       "<HL7 connection id>": { "hl7": { "listen": "10.20.4.15:2575", "senders": ["10.20.8.0/24"] } }
     }
   }
   ```

   Logins (spec 10.7) are the cell's by default: a connection's login is kept sealed in Silo, and passed to the agent for one call at a time. The connection names its database's address (its parameters `host`, `port`, `database`, `sslmode`), and `targets` lists the systems the cell may send this agent to: host names, `*.` wildcards, addresses and networks. With no targets, the agent takes no login from the cell. A host name outside the named ones must resolve wholly inside the listed networks, and is reached at those addresses only.

   A connection created with its login kept on the agent's host (custody `agent`) names it here instead, under `connections`: `dsn` or `dsnFile`, a URL of its database's kind: `postgres://user:password@host:5432/database?sslmode=...`, `mysql://user:password@host:3306/database?sslmode=...` (`disable`, `prefer`, `require` or `verify-full`, as for Postgres), `sqlserver://user:password@host:1433?database=...&encrypt=true` or `oracle://user:password@host:1521/service`. The cell then holds none.

   An SFTP connection read through the agent reaches only a server within `targets`, and only one presenting the host key the connection pins (its `host_key_sha256`); its login, a password or a private key, is the cell's, sealed to this agent for each read.

   `fileRoots` lists the directories a file share may be read beneath (spec 14.4): absolute paths on this host, such as where a network share is mounted. A file share connection's manifest names its root as `file:///…`; the agent lists a directory's regular files and reads a file in chunks only where the path, every link resolved, lies within one of these roots, and with none listed it reads no file. It never writes, and the host's own permissions still apply.

   `browser` turns on screen scraping (D327), for a system with no API, database or file to read or write: the Chromium-based browser installed on this host, which runs the connection's recorded steps. Without it no browser session runs.

   ```json
   "browser": { "executable": "/usr/bin/chromium", "maxSessions": 2 }
   ```

   `executable` is the browser's absolute path (Chrome, Chromium or Edge, kept up to date by the host's own updates); `maxSessions` is how many run at once (default 2, at most 8; each is a browser of its own, a few hundred megabytes while it runs). `noSandbox` runs the browser without its own sandbox: only where the agent itself runs in a container that is the sandbox. A connection's reads send only GET requests after signing in; for a system whose pages and searches are forms posted back, its owner sets `"browserReadsPost": true` under that connection in `connections`. On Windows the agent starts the browser (Edge or Chrome) itself, with the pipe's two handles in the C runtime's inheritance block and nothing else inherited, in a job object that ends it and everything it starts; that code is built and vetted, and is to be run on a Windows host at commissioning, as the rest of the agent's Windows code is.

   `replicationDsn` or `replicationDsnFile` is the read-only replication login used for change data capture, where the connection streams by it. A capture reader runs on, through tunnel drops, beyond any one call, so its login is always held here.

   `hl7` is where an HL7 v2 connection's feed is received (D308): `listen` (an address on this host and a port, `:2575` for every interface), `senders` (the addresses or networks of the systems that send, at least one; anything else is disconnected at once), and optionally `tlsCertFile` and `tlsKeyFile` (MLLP over TLS; the key file only the agent's user may read), `clientCaFile` (the senders' certificates must be signed by it) and `maxMessageKb` (at most 2048). The cell never opens a port: only this file does. Messages Silo sends go to the receiver the connection's manifest names, which must be within `targets` (over TLS for `mllps://`, trusting `webhookCaFile` beside the host's own).

   Optional settings:
   - `spoolMaxMb` (default 10240), `spoolMaxDays` (default 7) and `airGapped` (default spool age 30 days): the store-and-forward spool's bounds;
   - `serverName` and `endpointCaFile`: pin the endpoint's name and certificate authority;
   - `healthListen`: must be a loopback address (default `127.0.0.1:9440`);
   - `databaseCaFile`: a PEM bundle of an internal certificate authority, trusted for databases verified in full (see "Ports, proxies and certificates");
   - `fips`: `on` or `only`, Go's FIPS 140-3 mode (see "FIPS 140-3");
   - `discoveryDisabled`: discovery off on this host, whatever the cell authorises;
   - `discoveryPorts`: the ports a discovery port scan tries, in place of the usual ones (databases, file transfer, message brokers, HTTP);
   - `discoveryConfigPaths`: further files, absolute paths, that discovery's host configuration may read for the systems they name;
   - `maxConcurrentCalls`: default 32, at most 256;
   - `memoryLimitMb`: default 512, at most 4096.

3. Enrol once: `silo-agent enrol -config agent.json -token silo_enr_...`. The agent makes its P-256 key, which never leaves the host, and sends a signing request. It keeps the 30-day certificate the cell issues. It also makes an X25519 key for logins sealed to it (`stateDir/sealing.key`), and sends its public half.
4. Run under a service manager: `silo-agent run -config agent.json`. The installed binary is a launcher: it runs the agent as a child process, the update it last took if that is later than itself and intact, and restarts it onto the next. If the launcher goes, the child stops too. Asked to stop, the launcher closes the child's input, which the child takes as the request to finish its work and stop; a child still running after 10 seconds is interrupted (not on Windows) and after 30 killed.

## On Linux

`packaging/silo-agent.service` runs the agent under systemd as its own unprivileged user, with locked memory for logins, no core dumps, its state in `/var/lib/silo-agent` and the usual sandboxing. As root:

1. `useradd --system --home-dir /var/lib/silo-agent --shell /usr/sbin/nologin silo-agent`
2. `install -m 0755 silo-agent /usr/local/bin/silo-agent` and `install -d -m 0700 -o silo-agent -g silo-agent /etc/silo-agent`
3. Write `/etc/silo-agent/agent.json` with `"stateDir": "/var/lib/silo-agent"`, then `chown silo-agent: /etc/silo-agent/agent.json` and `chmod 600` it.
4. Enrol as the agent's user: `install -d -m 0700 -o silo-agent -g silo-agent /var/lib/silo-agent`, then `sudo -u silo-agent silo-agent enrol -config /etc/silo-agent/agent.json -token silo_enr_...`
5. `install -m 0644 packaging/silo-agent.service /etc/systemd/system/` then `systemctl daemon-reload && systemctl enable --now silo-agent`
6. Its log: `journalctl -u silo-agent`.

With screen scraping on (`browser`), install `packaging/silo-agent-browser.conf` as `/etc/systemd/system/silo-agent.service.d/browser.conf`: the browser compiles JavaScript as it runs (`MemoryDenyWriteExecute=false`) and its sandbox needs user, PID and network namespaces. The rest of the unit stays. The drop-in was proven under systemd (Debian 12, Chromium 156) by running the agent's browser tests with this unit's hardening: without the drop-in the browser does not start; with it every test passes, the browser's own sandbox on; and each of its two settings, and each of the three namespaces, was found needed. Where the host forbids unprivileged user namespaces (Ubuntu 23.10 and later, through AppArmor), the browser's package must allow its sandbox: see Chromium's `docs/security/apparmor-userns-restrictions.md`.

`ProtectHome=true` hides `/home`: a file share root (`fileRoots`) beneath it needs `ProtectHome=read-only` in a drop-in. On SELinux hosts the unit runs unconfined, as installed services do.

## Ports, proxies and certificates

- **The agent listens on one port only: its health endpoint, `127.0.0.1:9440` by default**, unless this file configures an HL7 feed's listener (`hl7`), which listens where it says, for the senders it lists, while the cell has the feed's capture with this agent. If something else holds the health port, the agent refuses to start and says so (`cannot listen on 127.0.0.1:9440 for health`); set `healthListen` to another loopback address and port. It needs no inbound port from outside the customer's network.
- **Outbound, it needs `agent.<cell>` on TCP 443 only**, directly or through an HTTP CONNECT proxy (`proxy`). A proxy that asks for a username and password takes them in its address (`http://user:password@proxy.corp:3128`, sent as Basic). Windows sign-in to a proxy (NTLM, Kerberos) is not supported: let the agent's host reach `agent.<cell>` without proxy sign-in.
- **A TLS-inspecting proxy breaks mutual TLS by design.** The agent refuses it and names the issuer of the certificate it was shown; exempt `agent.<cell>` from inspection.
- **Databases with certificates from an internal certificate authority:** set `databaseCaFile` to a PEM bundle of that CA. A connection with `sslmode` `verify-full` then trusts it beside the host's own (PostgreSQL, MySQL and MariaDB, SQL Server; Oracle uses its wallet). `require` and `prefer` encrypt without checking the certificate, as libpq's do; use `verify-full` where it matters.
- **Clocks:** keep the host on NTP. The agent's certificate is valid from five minutes before it was issued, so a clock up to five minutes slow is tolerated; beyond that the tunnel refuses to connect.

## FIPS 140-3

Set `"fips": "on"` or `"fips": "only"` in the configuration to run the agent in Go's FIPS 140-3 mode (the Go Cryptographic Module). The launcher starts the agent in it, `enrol` runs itself again in it, and an agent configured for it refuses to start without it. `on` uses the module's self-tested, approved implementations; `only` also refuses anything not approved. The agent's start-up log line says which it is running in (`fips140`, `fips140_enforced`).

What the agent uses is approved:
- its identity and sealing keys are P-256; logins the cell seals to it use HPKE with DHKEM(P-256, HKDF-SHA256) and AES-256-GCM;
- its spool seals records with AES-256-GCM under nonces the module generates;
- SSH (SFTP) offers NIST-curve key exchange, AES-CTR and HMAC-SHA2 only;
- TLS to the cell negotiates approved suites.

In `only` mode, three things are unavailable because they are not approved:
- OPC UA's signed security policies: the OPC UA standard identifies certificates by SHA-1;
- database logins by MD5 (PostgreSQL `md5`) or SHA-1 (MySQL `mysql_native_password`): use SCRAM-SHA-256 and `caching_sha2_password`;
- what an agent enrolled before this release made: its X25519 sealing key (it makes a P-256 one at its next certificate renewal) and spool segments written then (let them drain first).

Whether the Go Cryptographic Module in the Go release a build uses holds a current CMVP certificate is to be checked before a deployment says "FIPS 140-3 validated".

## On Windows

The same binary, built with `GOOS=windows GOARCH=amd64`, runs as a Windows service. In an elevated PowerShell:

1. Put `silo-agent.exe` in `C:\Program Files\Silo\` and the configuration in `C:\ProgramData\Silo\agent.json`, with `"stateDir": "C:\\ProgramData\\Silo\\state"`.
2. Enrol: `& "C:\Program Files\Silo\silo-agent.exe" enrol -config C:\ProgramData\Silo\agent.json -token silo_enr_...`. The state directory is made with a protected access list: you, SYSTEM and Administrators, inherited by everything made in it.
3. Install the service: `& "C:\Program Files\Silo\silo-agent.exe" service install -config C:\ProgramData\Silo\agent.json`. This registers **SiloAgent**:
   - it starts with the machine (delayed until the network is up) and runs `silo-agent run -config ...`;
   - it runs as its own virtual account, `NT SERVICE\SiloAgent`, which has no password and no rights beyond its own files;
   - the configuration, the state directory and the login files the configuration names (`dsnFile`, `replicationDsnFile`) are restricted to that account, SYSTEM and Administrators;
   - the service manager restarts it on failure (after 10 seconds, 30 seconds, then a minute; the count resets daily);
   - it starts at once (`-start=false` to leave it stopped).
4. Its log is in the Windows event log: Event Viewer, Windows Logs, Application, source `SiloAgent`, one event per log line, as an error, a warning or information.
5. To remove it: `silo-agent.exe service uninstall` (stops it, removes it and its event log source; the state directory stays).

On Windows the file permissions are access lists rather than modes. The agent refuses a configuration whose access list lets anyone read it but its owner, its own account, its service's account, SYSTEM and Administrators, and its error gives the `icacls` command that fixes it. Every file it writes (its key, sealing keys, grant key, spool and updates) gets the same protected list. Updates are kept beside the installed binary as `.exe` files and started by the launcher, so a running binary is never replaced.

**Not yet run on a Windows host.** The Windows code builds, and its tests compile for Windows. Run them on the first Windows host, then the steps above, as part of commissioning: `go test ./internal/private ./internal/update`, then install, enrol, a read, an update and uninstall.

## What it does today

- **Tunnel:**
  - heartbeats every 10 seconds;
  - work answered on one stream per piece of work;
  - reconnects with backoff;
  - works through an HTTP CONNECT proxy;
  - names the issuer when a TLS-inspecting proxy breaks mutual TLS;
  - stops when the cell revokes it.
- **Reads:** Postgres, MySQL (MariaDB too), SQL Server and Oracle, in the dialect the cell generates for each, all in pure Go (no database client to install). In Postgres, MySQL and Oracle each statement runs in a read-only transaction the server enforces, so a read cannot write. SQL Server has none: there, as in Oracle, a read must be one SELECT (anything else is refused before it runs) and its transaction is always rolled back; give the login only `db_datareader` (and `db_datawriter` only where Silo's writes are granted). Rows go back in frames up to the bound, with values as the cell reads them: numerics as their digits, moments in UTC to the millisecond, dates as dates, binary as hex. A failure is reported as the source's SQLSTATE, never its message.
  - Error numbers come back as the SQLSTATEs they stand for (SQL Server's 208 and Oracle's ORA-00942 as 42S02, a refused login as 28000), so the cell classifies them as it does Postgres's.
  - Oracle: the login's database is the service name, and the login is an ordinary Oracle user (Oracle's clients log on without regard to the name's case). NUMBER whole numbers are numbers and decimals keep their digits; DATE and TIMESTAMP (no zone) are their wall clock in UTC, so a DATE holding a date reads as that date.
  - MySQL runs on the binary protocol with prepared statements (go-mysql). Each session runs in UTC, so a `TIMESTAMP` reads as the moment it is, and counts the rows a statement matched, not only those it changed, so a granted update setting a value already there still counts its row.
- **Logins (spec 10.7):**
  - **Cell-held (the default).** The cell's credential service opens the connection's login for one piece of work and seals it to this agent's X25519 key with HPKE (RFC 9180: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-256-GCM, Go's `crypto/hpke`). The seal is bound to the organisation, this agent, the connection and the work's id, and valid for two minutes.
    - The agent opens it only for that work and only before it expires.
    - It connects only to a target the configuration allows (`login_refused`, with the reason, otherwise).
    - It uses one connection for the call, then closes it and wipes the password.
    - The password is unescaped straight into pages outside Go's heap, which the garbage collector never moves or copies. They are locked into memory so they are never swapped to disk, and kept out of core dumps. The copies made while decrypting and parsing are wiped at once. The driver's own working copies during authentication are not under the agent's control.
    - Where the host's memory-lock limit is too low (containers often allow 64 KB), the password is still held off the heap and wiped, and the agent warns once at start (`agent.logins_unlocked`; raise `LimitMEMLOCK` or `--ulimit memlock`). memguard's own memory layer (memcall) is used rather than its buffers, which crash the whole process on a lock they cannot take.
    - A new sealing key comes with each certificate renewal, and the one before is kept for work sealed before the cell heard.
  - **Agent-held.** The login stays in this file, with a small pool per connection, and the cell records each use as `held_by_agent`.
- **Change data capture:** Postgres logical replication (spec 10.4) from a publication the customer made, with their replication login. The cell leases a slot to one agent of the pool, and the agent makes the slot on first read. It sends each committed transaction up its own stream: a large one in parts, each change with its place in the log. Postgres hears only positions the cell acknowledged, so a failure replays from there and nothing is lost. A quiet publication holds no log back.
- **MySQL change data capture:** the binary log of a MySQL 8.0+ server, read as a replica does. The replica registers under the slot name the owner confirmed, so it shows in `SHOW REPLICAS`. The replication login needs `REPLICATION SLAVE` and `REPLICATION CLIENT`. The server must run with `binlog_format=ROW`, `binlog_row_image=FULL` and `binlog_row_metadata=FULL`; otherwise the reader refuses and logs which setting is wrong. The binary log carries every table on the server, but the agent reads only the tables the cell names (those the manifest streams by capture), and nothing else leaves the host. The server keeps no slot for the agent, so a binary log purged before it was read loses the capture.
- **SQL Server change data capture:** change tracking, polled once a second in a snapshot transaction. The database must track changes (`ALTER DATABASE ... SET CHANGE_TRACKING = ON`) and allow snapshot isolation (`ALLOW_SNAPSHOT_ISOLATION ON`), and each captured table must track changes (`ALTER TABLE ... ENABLE CHANGE_TRACKING`). The login needs `SELECT` and `VIEW CHANGE TRACKING` on the captured tables, and the agent reads only the tables the cell names. Change tracking keeps each row's latest change since the last read, not every step in between, and it records no commit time: a change's time is when the agent read it. If SQL Server cleans up tracking past the last acknowledged version, the capture is lost.
  - A slot that is gone or invalidated is reported lost, never made again.
  - The cell can have the agent drop the slot.
  - At most 16 readers. A capture the agent cannot read (no replication login, no room) is refused, so the cell offers it to another agent.
  - Set `max_slot_wal_keep_size` on the source, so that a slot nobody reads cannot fill its disk.
- **Store-and-forward (spec 10.6):** every change goes into a spool under `stateDir/spool` and up from there, in log order, so the reader carries on while the tunnel is down or the cell is slow.
  - Encryption: each record is sealed with AES-256-GCM under a key derived from a host key (`spool/host.key`, 0600) and a random salt in each segment. Positions, counts and times are readable and authenticated; values are not readable.
  - Bounds: at the size bound the reader waits, because the source still holds what is unread. Only when the slot is about to be invalidated does the oldest spooled data go, so the slot survives.
  - What goes is reported to the cell as a gap record: counts and a time range, no values. So is a record that will not open.
  - The cell receipts every record, a part of a large transaction included.
  - The heartbeat names the slots the agent reads and the spools holding what only they have, so the cell gives those slots back to it on reconnecting.
  - The spool's size and gaps are logged once a minute.
- **HL7 v2 (D308):**
  - **Feeds:** the cell leases an HL7 connection's capture to an agent whose file configures that connection's listener (others refuse it). The agent listens over MLLP (or MLLP over TLS), disconnects any sender not listed, and answers each message only once it is in the spool and on disk: AA (CA where the sender asks for enhanced acknowledgement in MSH-15), so a message the hospital's system was told is received survives this host failing; AR with the reason for a message with no MSH segment, one over the bound, or a spool that is full (which a sender sends again). Messages go up the capture stream in order and the spool lets each go once the cell has it.
  - **Sending:** `mllp.send` runs only on an execution grant for exactly its messages, to a receiver within `targets`; it checks each message's control id is its own, sends them in order and waits for each acknowledgement. AE, AR, CE or CR is the outcome and nothing after it is sent; a connection that breaks before the answer is opened again once and the same message, with the same control id, sent again. The cell is told the code and its HL7 error code, never the receiver's text.
- **Screen scraping (D327):** `browser.run` runs a connection's recorded browser session in the browser this host's owner named (`browser`): a read's sign-in steps then its object's steps, whose records go up as each page is read; or a write's statements, each a record's steps, only on the execution grant actions signed for exactly them (a grant runs once; a record's step failing stops the run there, and the records after it are not attempted). The steps are goto, fill, click, select, check, press, wait, expect, dialog, window and upload, and table, list, read and download to take records from the page.
  - **Driven over a pipe:** the browser runs headless and is driven over the DevTools protocol on its descriptors 3 and 4 (`--remote-debugging-pipe`), never a debugging port another process on the host could reach. No library: the agent speaks the protocol itself.
  - **Reach:** only the origins the work names, each on a host within `targets`. Two guards: the browser's resolver knows only those hosts (a host allowed by its network is pinned to the address the agent checked; every other name and address is not found, and no proxy is used), and every request the page, its frames and its workers make is held and checked before it goes (a redirect elsewhere fails the step as `blocked`). Pages cannot open a WebSocket, WebTransport or WebRTC peer, nor start a service worker or shared worker; a window a page opens is closed before it loads.
  - **Reads cannot post:** after signing in (at most four posts), a read sends only GET, HEAD and OPTIONS requests unless its connection's `browserReadsPost` is set; a form that would post is refused, and the step fails as `read_only`.
  - **The login:** sealed to this agent as every cell-held login is, opened into locked pages outside Go's heap, and typed into the page from there (or given to a system's HTTP login, once per origin): the message carrying it is built in those pages and wiped once written. It is never put in a script, read back or sent up. The browser's own copies while the page holds it are not under the agent's control.
  - **Nothing else leaves:** no screenshots, downloads refused, dialogs dismissed unless the steps say to accept them, a fresh profile each run (removed after, and any left by a stopped host removed at start), and the browser given only `PATH`, `HOME`, `USER`, the locale, `TZ`, `TMPDIR` and `XDG_RUNTIME_DIR` of the agent's environment. A failure is reported as the step's index and a reason (`not_found`, `expectation`, `http_status` with its status, `blocked`, `read_only`, `column_missing`, `page_unchanged`, ...), never the page's text.
  - **Frames and windows:** a step names the frame its element is in as a chain of frame selectors (a frameset's frames, a frame of another site's, which runs in a process of its own and is guarded as the page is: its requests checked, its scripts' reach cut); it runs in that frame, and its clicks and typing go to it. A window a page opens is held before it runs, given the same guards, and used by a `window` step (the newest, or back to the first); one that closes itself returns the steps to the first.
  - **Files:** a write's `upload` step puts a file (its text or base64 content, at most 2 MB, within its grant) in a file field, written into the run's own profile. A read's `download` step clicks an export's link or button and takes the one file it gives (50 MB by default, at most 200 MB; cancelled over it), which goes up in chunks for the cell to read as CSV or JSON Lines. At every other moment the browser's downloads are refused.
  - **One-time codes:** a login may carry an authenticator's secret (its base32 seed, or the otpauth:// URI it is set up from), sealed with the password; a `fill` step with `login: otp` types the code it gives now (TOTP, RFC 6238: SHA-1, SHA-256 or SHA-512, 6 or 8 digits). Codes sent by text or email, and push approvals, are not covered.
  - **Windows:** the browser is started with CreateProcess, its pipe handed over in the C runtime's inheritance block (descriptors 3 and 4, the only handles it inherits), in a job object that ends it and every process it starts. Built and vetted; not yet run on a Windows host.
- **Certificate renewal:** with a new key when less than 10 days are left (at 20 of 30).
- **Writes (spec 10.4):** a write runs only on an execution grant the cell's actions signed (Ed25519) for exactly its statements. The agent checks the grant itself, with the key the cell gave it at enrolment or renewal (`stateDir/grant.pem`):
  - the signature over the grant's exact text, and the signing key's id;
  - the expiry, the organisation and the connection;
  - the statement count, and the SHA-256 of the statements as they arrived.

  A grant runs once. A granted write runs in one transaction, and a statement that changes other than its expected rows rolls it all back. Anything else is refused with its reason, nothing runs, and the cell audits it.
- **Discovery (spec 10.5, chapter 19):** a scan runs only on a scan the cell's discovery service signed (Ed25519) for one run of an authorisation people approved, naming this agent. The agent checks it with the key the cell gave it at enrolment or renewal (`stateDir/discovery.pem`): the signature over the scan's exact text, the organisation and agent, the start-by time, and the SHA-256 of the authorisation document it carries. A scan runs once. Targets, methods, the host bound and the expiry come from that document alone; there is no default subnet, and nothing is inferred from the agent's own address. `discoveryDisabled` refuses every scan. What it does:
  - **host configuration:** ODBC data sources (`odbc.ini` files, and the registry on Windows), network mounts, cron files and `discoveryConfigPaths`. From each it takes only which system it names, where, and what it appears to be, never a user, password, database name, path or command, and reports only systems within the targets;
  - **catalogue introspection:** of the connections this agent holds a login for, where the host is a target. It runs a fixed list of Postgres catalogue statements in a read-only transaction: schemas, tables, columns and types, keys, and the planner's row estimates. It never reads a row;
  - **port scan:** the targets' hosts, at most 50 new hosts a second and 2 connections per host, within the host bound. It recognises what answers without logging in or asking for data: a banner, Postgres's SSL request, SQL Server's pre-login, or an HTTP HEAD;
  - OPC UA and MQTT are reported as unavailable for now.

  Every probe is reported, and the scan stops at its authorisation's expiry or when the cell stops it. The sovereign build (`go build -tags sovereign`) leaves discovery out entirely.
- **Updates through Fleet (spec 10.7, 11.4):** the agent asks the cell hourly (the first time 1 to 5 minutes after starting) whether to update. The cell answers from the releases Fleet promoted to agent-stable, the pool's update policy (the cell's waves, a pinned version, or a version someone approved) and one agent of a pool at a time. The agent trusts the cell for none of it. It takes an update only when:
  - the channel head and the release manifest each carry a valid signature by a release key built into it (`ReleaseKeys`), over the exact text it received;
  - the head is on agent-stable and names this manifest, so a release that was registered but never promoted is refused;
  - the release is for this build target and names a binary for this platform, with the version and digest offered;
  - the version is later than its own and has not failed on this host before;
  - the downloaded bytes, fetched over its mutual TLS connection, hash to the digest.

  The binary goes into `stateDir/bin` (0700), beside the one it ran before, and the agent stops, finishing the work in hand for up to a minute, for its launcher to start the new one.
  - **A failed update:** an update that exits with a failure within two minutes of starting is undone. The launcher goes back to the binary before and remembers that version as failed, and the agent tells the cell (`agent_update_refused`, `failed_to_start`).
  - **Going back on the cell's word:** when a wave fails its gates, the cell tells the agents it updated to go back. An agent goes back only to the binary it kept, never to a download.
  - **Refusals:** a refusal is reported with its reason, and kept to send again if the cell cannot be reached.

  The sovereign build takes no update through the tunnel. Its releases reach the sovereign cell as bundles that cleared staff countersign, and are installed from there.
- **Logs:** JSON lines with counts, durations and outcomes only. They never contain statements, values or rows. Crash dumps are off: no tracebacks with memory, and no core files where the host allows it.

## Still to come

- discovery catalogues of databases other than Postgres;
- the sovereign agent taking its countersigned updates (with the on-premises Fleet agent's bundles);

The tunnel's frames are defined in `app/server/src/contracts/connect-runtime/agentTunnel.contract.ts` and mirrored in `internal/protocol`.
