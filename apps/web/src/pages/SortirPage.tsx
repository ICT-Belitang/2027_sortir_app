/**
 * Sortir screen (ICT-15): delivery form + INPUT mode, replacing the legacy /gabahtext.
 * INPUT mode only (decision 2026-12-03): type sacks and kg per sack per grade.
 * The server re-checks everything; this screen shows the same numbers first.
 */
import {
  cloneElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { ApiError, ApiRequestError, useApiGet, useApiSend } from '../api';
import { formatDateTime, formatKg } from '../format';
import {
  buildLines,
  emptyDraft,
  hasInput,
  KG_PER_SACK_OPTIONS,
  kgString,
  requestBody,
  summarize,
  validate,
  type Cents,
  type Draft,
  type FieldError,
  type Grade,
  type ProductType,
} from '../turus/sortir';
import './sortir.css';

interface NotaOption {
  notaId: number;
  notaNo: string;
  productId: number;
  truckPlate: string | null;
  nettoKg: string | null;
  weighingDone: boolean;
  /** The ERP has another nota with this number: not selectable (nota_ambiguous). */
  duplicate?: boolean;
}
interface NotaDetail extends NotaOption {
  supplierName: string | null;
  productName: string | null;
  startedAt: string | null;
}
interface Option {
  id: number;
  name: string;
}
interface MeTerminal {
  terminal: { id: string; code: string } | null;
  site: { code: string; name: string } | null;
}
interface Saved {
  code: string;
  notaNo: string;
  totalKg: string;
  selisihKg: string | null;
}

const DRAFT_KEY = 'turus-sortir-draft:v1';
const DUPLICATE_NOTA =
  'Nomor nota ini dipakai lebih dari satu nota timbang di ERP. Pilih nota lain atau hubungi admin.';
const kg = (c: Cents) => formatKg(kgString(c));
const signedKg = (c: Cents) => (c > 0 ? `+${kg(c)}` : kg(c));
/** Colour of the selisih: none (no netto yet), zero, over or under the netto. */
const selisihTone = (c: Cents | null) =>
  c === null ? 'none' : c === 0 ? 'zero' : c > 0 ? 'over' : 'under';

function loadDraft(): { draft: Draft; savedAt: string } | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { draft: Draft; savedAt: string };
    return { draft: { ...emptyDraft(), ...parsed.draft }, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function SortirPage() {
  const me = useApiGet<MeTerminal>('/api/v1/me/terminal');
  if (me.loading && !me.data) return <p className="muted">Memuat…</p>;
  if (me.error || !me.data) {
    return (
      <p role="alert" className="alert alert-error">
        Gagal memuat terminal ({me.error?.message}).
      </p>
    );
  }
  if (!me.data.site) {
    return (
      <p role="alert" className="alert alert-warning">
        Akun Anda belum diberi site. Hubungi admin ICT.
      </p>
    );
  }
  if (!me.data.terminal) return <TerminalPicker onPicked={me.reload} />;
  return <SortirForm terminalCode={me.data.terminal.code} siteName={me.data.site.name} />;
}

/** An operator must hold a terminal before saving (one terminal per user). */
function TerminalPicker({ onPicked }: { onPicked: () => void }) {
  const list = useApiGet<{
    terminals: {
      id: string;
      code: string;
      name: string;
      free: boolean;
      assignedTo: { name: string } | null;
    }[];
  }>('/api/v1/terminals');
  const send = useApiSend();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const pick = async (id: string) => {
    setBusy(id);
    setErr(null);
    try {
      await send('POST', `/api/v1/terminals/${id}/assign`);
      onPicked();
    } catch (e) {
      setErr((e as Error).message);
      list.reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card picker" aria-labelledby="pick-title">
      <h1 id="pick-title">Pilih terminal</h1>
      <p className="muted">Sebelum menyortir, pilih terminal yang Anda pakai.</p>
      {list.loading && !list.data && <p className="muted">Memuat…</p>}
      {err && (
        <p role="alert" className="alert alert-error">
          {err}
        </p>
      )}
      <ul className="terminal-list">
        {list.data?.terminals.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              disabled={!t.free || busy !== null}
              onClick={() => void pick(t.id)}
            >
              <span>
                <strong>{t.code}</strong> {t.name}
              </span>
              <span className={`badge ${t.free ? 'badge-success' : 'badge-neutral'}`}>
                {t.free ? 'Kosong' : `Dipakai ${t.assignedTo?.name ?? 'orang lain'}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SortirForm({ terminalCode, siteName }: { terminalCode: string; siteName: string }) {
  const [restored] = useState(loadDraft);
  const [input, setDraft] = useState<Draft>(() => restored?.draft ?? emptyDraft());
  const [showRestored, setShowRestored] = useState(!!restored && hasInput(restored.draft));
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const send = useApiSend();

  const notas = useApiGet<{ notas: NotaOption[] }>('/api/v1/master/notas');
  const nota = useApiGet<NotaDetail>(
    input.notaNo ? `/api/v1/master/notas/${encodeURIComponent(input.notaNo)}` : null,
  );
  const products = useApiGet<{ products: Option[] }>('/api/v1/master/products');
  const warehouses = useApiGet<{ warehouses: Option[] }>('/api/v1/master/warehouses');
  const truckTypes = useApiGet<{ truckTypes: Option[] }>('/api/v1/master/truck-types');

  // Defaults the operator did not pick: the nota's own item, and the only warehouse.
  // Derived (not copied into state), so changing the nota updates them.
  const notaProductId = nota.data?.notaNo === input.notaNo ? nota.data.productId : null;
  const warehouseList = warehouses.data?.warehouses;
  const onlyWarehouse = warehouseList?.length === 1 ? warehouseList[0]!.id : null;
  const draft = useMemo<Draft>(
    () => ({
      ...input,
      parentProductId: input.parentProductId ?? notaProductId,
      warehouseId: input.warehouseId ?? onlyWarehouse,
    }),
    [input, notaProductId, onlyWarehouse],
  );
  const pid = draft.parentProductId;
  const grades = useApiGet<{ grades: Grade[] }>(
    pid ? `/api/v1/master/products/${pid}/grades` : null,
  );
  const ptype = useApiGet<{ productType: ProductType | null }>(
    pid ? `/api/v1/master/products/${pid}/type` : null,
  );

  // Keep the draft through a refresh (ICT-15).
  useEffect(() => {
    try {
      if (hasInput(input)) {
        localStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({ draft: input, savedAt: new Date().toISOString() }),
        );
      } else {
        localStorage.removeItem(DRAFT_KEY);
      }
    } catch {
      // Storage full or blocked: the screen still works, only the draft is not kept.
    }
  }, [input]);

  const gradeList = useMemo(
    () => (pid && grades.data ? grades.data.grades : []),
    [pid, grades.data],
  );
  const grid = useMemo(() => buildLines(gradeList, draft), [gradeList, draft]);
  const notaDetail = nota.data?.notaNo === draft.notaNo ? nota.data : null;
  const productType = ptype.data?.productType ?? null;
  const summary = useMemo(
    () => summarize(grid.lines, notaDetail?.weighingDone ? notaDetail.nettoKg : null, productType),
    [grid.lines, notaDetail, productType],
  );
  // A nota number used twice in the ERP can only come from an old draft (the option is
  // disabled); the server refuses it too.
  const duplicateNota = (notas.data?.notas ?? []).some(
    (n) => n.duplicate && n.notaNo === draft.notaNo,
  );
  const errors = [
    ...(duplicateNota ? [{ field: 'nota', message: DUPLICATE_NOTA }] : []),
    ...validate(draft, grid, summary).filter((e) => !(duplicateNota && e.field === 'nota')),
  ];
  const errorFor = (field: string) =>
    attempted ? errors.find((e) => e.field === field) : undefined;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const setCell = (kind: 'sacks' | 'kgs', gradeId: number, value: string) =>
    setDraft((d) => ({ ...d, [kind]: { ...d[kind], [gradeId]: value } }));

  const reset = () => {
    setDraft(emptyDraft());
    setAttempted(false);
    setSaveError(null);
    setShowRestored(false);
  };

  const trySave = () => {
    setAttempted(true);
    setSaveError(null);
    if (errors.length > 0) {
      // Error summary first, so the operator sees everything to fix (focus-management).
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    dialogRef.current?.showModal();
  };

  const confirmSave = async () => {
    dialogRef.current?.close();
    setSaving(true);
    try {
      const res = await send<Saved>('POST', '/api/v1/turus', requestBody(draft, grid.lines));
      setSaved(res);
      reset();
      notas.reload();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      setSaveError(
        code === 'nota_taken'
          ? `${(e as Error).message}. Pilih nota lain.`
          : code === 'nota_ambiguous'
            ? (e as Error).message
            : code === 'no_terminal'
              ? 'Anda belum memakai terminal. Muat ulang halaman dan pilih terminal.'
              : `Gagal menyimpan: ${(e as Error).message}${
                  e instanceof ApiRequestError && e.body.fields?.length
                    ? ` (${e.body.fields.join(', ')})`
                    : ''
                }`,
      );
      if (code === 'nota_taken' || code === 'nota_ambiguous') notas.reload();
    } finally {
      setSaving(false);
    }
  };

  /** Enter in a sack cell jumps to the next row's sack cell (fast keyboard entry). */
  const nextOnEnter = (index: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const next = gradeList[index + 1];
    document.getElementById(next ? `sacks-${next.id}` : 'save')?.focus();
  };

  if (saved) {
    return (
      <section className="card success" aria-live="polite">
        <span className="success-icon" aria-hidden="true">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M5 12.5l4.5 4.5L19 7.5" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        </span>
        <h1>Turus tersimpan</h1>
        <p>
          <strong className="code">{saved.code}</strong> untuk nota {saved.notaNo}, total{' '}
          {formatKg(saved.totalKg)}. PR dikirim ke ERP otomatis setelah timbangan selesai.
        </p>
        <button type="button" className="primary" autoFocus onClick={() => setSaved(null)}>
          Mulai turus baru
        </button>
      </section>
    );
  }

  const allNotas = notas.data?.notas ?? [];
  // A nota number the ERP holds twice is not processed: it is left out of the list and
  // shown as a notice, so the operator knows why that truck's nota is missing.
  const notaList = allNotas.filter((n) => !n.duplicate);
  const duplicateNotas = [...new Set(allNotas.filter((n) => n.duplicate).map((n) => n.notaNo))].map(
    (notaNo) => {
      const same = allNotas.filter((n) => n.notaNo === notaNo);
      return {
        notaNo,
        count: same.length,
        plates: [...new Set(same.map((n) => n.truckPlate ?? '-'))].join(', '),
      };
    },
  );
  const masterError = [notas, products, warehouses].find((q) => q.error)?.error;

  return (
    <div className="sortir">
      <header className="page-head">
        <h1>Sortir</h1>
        <p className="chip">
          {siteName} · Terminal <strong>{terminalCode}</strong>
        </p>
      </header>

      {showRestored && restored && (
        <div className="alert alert-info" role="status">
          <span>Draft dari {formatDateTime(restored.savedAt)} dipulihkan.</span>
          <button type="button" onClick={() => setShowRestored(false)}>
            Lanjutkan
          </button>
          <button type="button" onClick={reset}>
            Buang draft
          </button>
        </div>
      )}
      {duplicateNotas.length > 0 && (
        <div className="alert alert-warning duplicate-notas" role="status">
          <strong>Nota timbang ganda di ERP, tidak diproses:</strong>
          <ul>
            {duplicateNotas.map((d) => (
              <li key={d.notaNo}>
                <strong>{d.notaNo}</strong> dipakai {d.count} nota timbang (kendaraan {d.plates})
              </li>
            ))}
          </ul>
          <span>
            Nota ini tidak bisa disortir sampai nomornya diperbaiki di ERP. Hubungi admin.
          </span>
        </div>
      )}
      {masterError && (
        <p role="alert" className="alert alert-error">
          Data ERP gagal dimuat: {masterError.message}
        </p>
      )}

      {attempted && errors.length > 0 && (
        <div
          ref={summaryRef}
          tabIndex={-1}
          role="alert"
          className="alert alert-error summary-errors"
        >
          <strong>Belum bisa disimpan. Perbaiki:</strong>
          <ul>
            {errors.map((e, i) => (
              <li key={i}>
                <a
                  href={`#${e.field}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    document.getElementById(e.field)?.focus();
                  }}
                >
                  {e.message}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="sortir-grid">
        <div className="sortir-main">
          <fieldset className="card">
            <legend>
              <span className="legend-step" aria-hidden="true">
                1
              </span>
              Pengiriman
            </legend>
            <div className="fields">
              <Field label="Nota timbang" required error={errorFor('nota')} wide>
                <select
                  id="nota"
                  value={draft.notaNo}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      notaNo: e.target.value,
                      // A new nota brings its own item; the counts stay.
                      parentProductId: null,
                    }))
                  }
                >
                  <option value="">
                    {notas.loading && !notas.data
                      ? 'Memuat nota…'
                      : notaList.length
                        ? '— Pilih nota —'
                        : 'Tidak ada nota yang belum disortir'}
                  </option>
                  {draft.notaNo && !notaList.some((n) => n.notaNo === draft.notaNo) && (
                    <option value={draft.notaNo}>
                      {draft.notaNo} (
                      {duplicateNota ? 'nomor ganda, tidak diproses' : 'tidak tersedia lagi'})
                    </option>
                  )}
                  {notaList.map((n) => (
                    <option key={n.notaId} value={n.notaNo}>
                      {n.notaNo} · {n.truckPlate ?? '-'} ·{' '}
                      {n.weighingDone && n.nettoKg
                        ? `netto ${formatKg(n.nettoKg)}`
                        : 'belum selesai timbang'}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Supplier">
                <input id="supplier" readOnly value={notaDetail?.supplierName ?? ''} />
              </Field>
              <Field label="Plat kendaraan">
                <input id="plate" readOnly value={notaDetail?.truckPlate ?? ''} />
              </Field>
              <Field label="Item (gabah/beras)" required error={errorFor('product')}>
                <select
                  id="product"
                  value={draft.parentProductId ?? ''}
                  onChange={(e) =>
                    set('parentProductId', e.target.value ? Number(e.target.value) : null)
                  }
                >
                  <option value="">— Pilih item —</option>
                  {products.data?.products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Gudang" required error={errorFor('warehouse')}>
                <select
                  id="warehouse"
                  value={draft.warehouseId ?? ''}
                  onChange={(e) =>
                    set('warehouseId', e.target.value ? Number(e.target.value) : null)
                  }
                >
                  <option value="">— Pilih gudang —</option>
                  {warehouseList?.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="Berat per zak (default)"
                required
                help="Dipakai semua baris kecuali diubah"
              >
                <select
                  id="kgPerSack"
                  value={draft.kgPerSack}
                  onChange={(e) => set('kgPerSack', Number(e.target.value))}
                >
                  {KG_PER_SACK_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {k} kg
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Jenis truk">
                <select
                  id="truckType"
                  value={draft.truckType}
                  onChange={(e) => set('truckType', e.target.value)}
                >
                  {truckTypes.data?.truckTypes.map((t) => (
                    <option key={t.id} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Rombongan">
                <input
                  id="rombongan"
                  maxLength={100}
                  value={draft.rombongan}
                  onChange={(e) => set('rombongan', e.target.value)}
                />
              </Field>
              <Field label="Zak tolak" error={errorFor('zakTolak')}>
                <input
                  id="zakTolak"
                  inputMode="numeric"
                  className="num"
                  value={draft.zakTolak}
                  onChange={(e) => set('zakTolak', e.target.value)}
                />
              </Field>
            </div>
          </fieldset>

          <fieldset className="card">
            <legend>
              <span className="legend-step" aria-hidden="true">
                2
              </span>
              Input zak per grade
            </legend>
            {!pid ? (
              <p className="muted empty-lines" id="lines" tabIndex={-1}>
                Pilih nota dan item dulu.
              </p>
            ) : grades.loading && !grades.data ? (
              <p className="muted empty-lines">Memuat grade…</p>
            ) : gradeList.length === 0 ? (
              <p className="muted empty-lines" id="lines" tabIndex={-1}>
                Item ini tidak punya grade di ERP.
              </p>
            ) : (
              <table className="grid grade-grid" id="lines" tabIndex={-1}>
                <thead>
                  <tr>
                    <th scope="col">Grade</th>
                    <th scope="col" className="num">
                      Jumlah zak
                    </th>
                    <th scope="col" className="num">
                      Kg / zak
                    </th>
                    <th scope="col" className="num">
                      Berat
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {gradeList.map((g, i) => {
                    const line = grid.lines.find((l) => l.gradeId === g.id);
                    const sackErr = errorFor(`sacks-${g.id}`);
                    const kgErr = errorFor(`kg-${g.id}`);
                    return (
                      <tr key={g.id} className={line ? 'filled' : undefined}>
                        <th scope="row">
                          <label htmlFor={`sacks-${g.id}`}>{g.name}</label>
                          {(sackErr ?? kgErr) && (
                            <span className="cell-error" id={`err-${g.id}`}>
                              {(sackErr ?? kgErr)!.message.replace(`${g.name}: `, '')}
                            </span>
                          )}
                        </th>
                        <td>
                          <input
                            id={`sacks-${g.id}`}
                            className="num"
                            inputMode="numeric"
                            autoComplete="off"
                            aria-invalid={!!sackErr}
                            aria-describedby={sackErr ? `err-${g.id}` : undefined}
                            value={draft.sacks[g.id] ?? ''}
                            onChange={(e) => setCell('sacks', g.id, e.target.value)}
                            onKeyDown={nextOnEnter(i)}
                          />
                        </td>
                        <td>
                          <input
                            id={`kg-${g.id}`}
                            className="num kg-input"
                            inputMode="decimal"
                            autoComplete="off"
                            aria-label={`Kg per zak ${g.name}`}
                            aria-invalid={!!kgErr}
                            aria-describedby={kgErr ? `err-${g.id}` : undefined}
                            placeholder={String(draft.kgPerSack)}
                            value={draft.kgs[g.id] ?? ''}
                            onChange={(e) => setCell('kgs', g.id, e.target.value)}
                          />
                        </td>
                        <td className="num weight">{line ? kg(line.cents) : '–'}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    <td className="num">{summary.totalSacks} zak</td>
                    <td />
                    <td className="num">{kg(summary.totalCents)}</td>
                  </tr>
                </tfoot>
              </table>
            )}
          </fieldset>
        </div>

        <aside className="card sortir-summary" aria-labelledby="summary-title">
          <h2 id="summary-title">Ringkasan</h2>
          <div aria-live="polite">
            <dl className="stats">
              <div className="stat">
                <dt>Total zak</dt>
                <dd className="num">{summary.totalSacks}</dd>
              </div>
              <div className="stat">
                <dt>Total hitung</dt>
                <dd className="num">{kg(summary.totalCents)}</dd>
              </div>
            </dl>
            <dl className="totals">
              <dt>Netto timbangan</dt>
              <dd className="num">
                {summary.nettoCents !== null ? (
                  kg(summary.nettoCents)
                ) : notaDetail ? (
                  <span className="badge badge-info">Menunggu timbang</span>
                ) : (
                  '–'
                )}
              </dd>
              <dt>Kategori</dt>
              <dd>
                {!pid
                  ? '–'
                  : ptype.loading && !ptype.data
                    ? 'memeriksa…'
                    : productType === 'gabah'
                      ? 'GABAH'
                      : productType === 'non_gabah'
                        ? 'Bukan GABAH'
                        : 'belum diketahui'}
              </dd>
            </dl>
            <p className={`selisih selisih-${selisihTone(summary.selisihCents)}`}>
              <span className="selisih-label">Selisih</span>
              <span className="selisih-value num">
                {summary.selisihCents !== null ? signedKg(summary.selisihCents) : '–'}
              </span>
              <span className="selisih-hint">
                {summary.selisihCents === null
                  ? notaDetail
                    ? 'Muncul setelah timbangan selesai'
                    : 'Pilih nota untuk melihat selisih'
                  : summary.selisihCents > 0
                    ? 'hitung lebih dari netto'
                    : summary.selisihCents < 0
                      ? 'hitung kurang dari netto'
                      : 'hitung sama dengan netto'}
              </span>
            </p>
          </div>

          <h3 className="preview-title">Pratinjau PR</h3>
          {summary.preview.length === 0 ? (
            <p className="muted">Belum ada baris.</p>
          ) : (
            <table className="preview">
              <thead>
                <tr>
                  <th scope="col">Grade</th>
                  <th scope="col" className="num">
                    Qty PR
                  </th>
                </tr>
              </thead>
              <tbody>
                {summary.preview.map((p, i) => (
                  <tr key={p.gradeId} className={p.prCents <= 0 ? 'bad' : undefined}>
                    <td>
                      {p.name}
                      {i === 0 && p.prCents !== p.countedCents && (
                        <span className="hint">dari {kg(p.countedCents)}</span>
                      )}
                    </td>
                    <td className="num">{kg(p.prCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total PR</th>
                  <td className="num">{kg(summary.prTotalCents)}</td>
                </tr>
              </tfoot>
            </table>
          )}
          {summary.needsCategory && (
            <p className="alert alert-warning">
              Hitung kurang dari netto dan kategori produk belum diketahui: PR menunggu kategori
              dari ERP (GABAH ditambah ke baris terbesar, bukan GABAH tetap).
            </p>
          )}
          {summary.problem && (
            <p role="alert" className="alert alert-error">
              {summary.problem}
            </p>
          )}
          {saveError && (
            <p role="alert" className="alert alert-error">
              {saveError}
            </p>
          )}
          <div className="actions">
            <button
              id="save"
              type="button"
              className="primary"
              disabled={saving}
              aria-describedby={summary.problem ? undefined : 'save-help'}
              onClick={trySave}
            >
              {saving ? 'Menyimpan…' : 'Simpan turus'}
            </button>
            <button type="button" onClick={reset} disabled={saving || !hasInput(draft)}>
              Kosongkan
            </button>
          </div>
          <p id="save-help" className="muted small">
            Draft tersimpan otomatis di browser ini sampai turus disimpan.
          </p>
        </aside>
      </div>

      <dialog ref={dialogRef} className="confirm" aria-labelledby="confirm-title">
        <h2 id="confirm-title">Simpan turus ini?</h2>
        <dl className="totals">
          <dt>Nota</dt>
          <dd>{draft.notaNo}</dd>
          <dt>Baris</dt>
          <dd className="num">{grid.lines.length}</dd>
          <dt>Total zak</dt>
          <dd className="num">{summary.totalSacks}</dd>
          <dt>Total hitung</dt>
          <dd className="num">{kg(summary.totalCents)}</dd>
          <dt>Selisih</dt>
          <dd className={`num selisih-text selisih-${selisihTone(summary.selisihCents)}`}>
            {summary.selisihCents !== null ? signedKg(summary.selisihCents) : 'belum ada netto'}
          </dd>
        </dl>
        <p className="muted small">
          Setelah disimpan, nota ini tidak bisa dipilih lagi. Pembatalan hanya lewat admin.
        </p>
        <div className="actions">
          <button type="button" className="primary" autoFocus onClick={() => void confirmSave()}>
            Ya, simpan
          </button>
          <button type="button" onClick={() => dialogRef.current?.close()}>
            Periksa lagi
          </button>
        </div>
      </dialog>
    </div>
  );
}

function Field({
  label,
  required,
  error,
  help,
  wide,
  children,
}: {
  label: string;
  required?: boolean;
  error?: FieldError | undefined;
  help?: string;
  wide?: boolean;
  children: ReactElement<{ id: string }>;
}) {
  const id = children.props.id;
  const describedBy = [error && `${id}-error`, help && `${id}-help`].filter(Boolean).join(' ');
  return (
    <div className={`field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>
        {label}
        {required && (
          <span className="req" aria-hidden="true">
            {' '}
            *
          </span>
        )}
      </label>
      {/* Wire the error/help text to the control for screen readers. */}
      <ControlWithA11y describedBy={describedBy} invalid={!!error} required={!!required}>
        {children}
      </ControlWithA11y>
      {help && (
        <span id={`${id}-help`} className="muted small">
          {help}
        </span>
      )}
      {error && (
        <span id={`${id}-error`} className="field-error">
          {error.message}
        </span>
      )}
    </div>
  );
}

function ControlWithA11y({
  describedBy,
  invalid,
  required,
  children,
}: {
  describedBy: string;
  invalid: boolean;
  required: boolean;
  children: ReactElement<{ id: string }>;
}) {
  return cloneElement(children as ReactElement<Record<string, unknown>>, {
    'aria-describedby': describedBy || undefined,
    'aria-invalid': invalid || undefined,
    'aria-required': required || undefined,
  });
}
