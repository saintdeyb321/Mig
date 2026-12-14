import { Button, Card, Input, Select } from '../../../shared/ui';
import { useState } from 'react';
import { useLocalBackup } from '../hooks/useLocalBackup.js';

export default function BackupPanel({ user, businessId = user?.businessId, businessName, onClose }) {
  const [encrypted, setEncrypted] = useState(true), [password, setPassword] = useState(''), [repeat, setRepeat] = useState('');
  const [pending, setPending] = useState(false), [photos, setPhotos] = useState(false), [consent, setConsent] = useState(false);
  const [maxRecords, setMaxRecords] = useState(2000), [file, setFile] = useState(null);
  const backup = useLocalBackup(user, businessId);
  if (user?.role !== 'superadmin') return null;
  const exportData = async (localOnly, inventory = false) => {
    try {
      if (encrypted && (password.length < 12 || password.length > 1024 || password !== repeat)) return;
      await backup.exportBackup({ localOnly, inventory, pending: localOnly && pending, photos: localOnly && photos,
        password: encrypted ? password : '', consent, maxRecords });
    } finally { setPassword(''); setRepeat(''); }
  };
  const valid = consent && (!encrypted || password.length >= 12 && password.length <= 1024 && password === repeat);
  return <Card className="grid min-w-0 gap-5 border-t-2 border-t-primary bg-linear-to-br from-panel via-panel to-primary-soft/60 text-sm leading-relaxed [&>label]:space-y-2" aria-label="Backup local Spark">
    <h3 className="text-lg font-bold text-brand-deep">Datos de {businessName || businessId}</h3>
    <p>La lectura se limita al negocio elegido y usa un permiso de 10 minutos. El archivo excluye cuentas Authentication, credenciales, Storage y archivos de otros dispositivos.</p>
    <label className="text-sm leading-relaxed">Límite total de documentos Firestore <Select value={maxRecords} disabled={backup.busy} onChange={event => setMaxRecords(Number(event.target.value))}>
      {[100, 500, 2000, 5000].map(value => <option key={value} value={value}>{value}</option>)}
    </Select></label>
    <p>Páginas de hasta 200; límite adicional de 16 MiB remotos. Cada descarga consume lecturas de tu cuota Spark. Una colección inaccesible o limitada figura expresamente en el manifiesto.</p>
    <label className="text-sm leading-relaxed"><Input type="checkbox" checked={encrypted} disabled={backup.busy} onChange={event => setEncrypted(event.target.checked)} /> Cifrar archivo (recomendado)</label>
    {!encrypted && <p role="alert">El JSON sin cifrar contiene información personal/comercial; guárdalo en un lugar privado.</p>}
    {encrypted && <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm leading-relaxed">Contraseña (no se guarda) <Input type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} disabled={backup.busy} /></label>
      <label className="text-sm leading-relaxed">Repetir contraseña <Input type="password" autoComplete="new-password" value={repeat} onChange={event => setRepeat(event.target.value)} disabled={backup.busy} /></label>
      <p className="text-xs text-muted sm:col-span-2">Si la pierdes, no podremos recuperar el archivo cifrado.</p>
    </div>}
    <label className="text-sm leading-relaxed"><Input type="checkbox" checked={consent} disabled={backup.busy} onChange={event => setConsent(event.target.checked)} /> Autorizo estas lecturas y la descarga de información de este negocio en este equipo.</label>
    <div className="rounded-xl border border-finance-line bg-success-soft p-3">
      <h4 className="font-bold text-success">Resumen empresarial Excel</h4>
      <p className="mb-2 text-xs">Hasta {Math.min(500, maxRecords)} documentos de negocio, licencia, sedes, catálogo y personal. Excluye movimientos financieros. El Excel se descarga sin cifrar.</p>
      <Button variant="success" disabled={backup.busy || !consent} onClick={() => void backup.exportSummary({ consent, businessName, maxRecords: Math.min(500, maxRecords) })}>Descargar resumen Excel</Button>
    </div>
    <div className="flex flex-wrap gap-2"><Button disabled={backup.busy || !valid} onClick={() => void exportData(false)}>{encrypted ? 'Descargar copia cifrada' : 'Descargar copia JSON'}</Button> <Button variant="secondary" disabled={backup.busy || !valid} onClick={() => void exportData(false, true)}>Inventariar rutas y referencias</Button></div>
    <p>Inventario de colecciones declaradas y subcolecciones históricas conocidas de jobs; no puede enumerar rutas desconocidas o padres ausentes. Las referencias se informan sin seguirlas ni asumir que sean de este negocio.</p>
    <fieldset disabled={backup.busy} className="grid min-w-0 gap-3 rounded-2xl border border-primary/15 bg-primary-soft/25 p-4">
      <legend className="px-2 text-sm font-bold text-brand-deep">Archivo separado del dispositivo (siempre cifrado)</legend>
      <label className="text-sm leading-relaxed"><Input type="checkbox" checked={pending} onChange={event => setPending(event.target.checked)} /> Consiento exportar mis pendientes cifrados, sin sincronizarlos (hasta 500 ventas/500 cajas inspeccionadas)</label>
      <label className="text-sm leading-relaxed"><Input type="checkbox" checked={photos} onChange={event => setPhotos(event.target.checked)} /> Consiento exportar mis fotos locales (hasta 100, 4 MiB)</label>
      <Button disabled={!encrypted || !valid || !pending && !photos} onClick={() => void exportData(true)}>Descargar pendientes/fotos del dispositivo</Button>
    </fieldset>
    <fieldset disabled={backup.busy} className="grid min-w-0 gap-3 rounded-2xl border border-primary/15 bg-primary-soft/25 p-4">
      <legend className="px-2 text-sm font-bold text-brand-deep">Comprobar archivo local / dry-run sin escrituras</legend>
      <Input aria-label="Archivo de backup" type="file" accept="application/json,.json" onChange={event => setFile(event.target.files[0] ?? null)} />
      <Button disabled={!file} onClick={async () => { try { await backup.verifyFile(file, password); } finally { setPassword(''); setRepeat(''); } }}>Verificar integridad (0 escrituras)</Button>
    </fieldset>
    <fieldset disabled={backup.busy} className="space-y-3 rounded-2xl border border-warning/20 bg-warning-soft/30 p-4">
      <legend className="px-2 font-bold text-warning">Preparación de baja · sin eliminación</legend>
      <p className="text-xs">Primero descarga/verifica los datos y un inventario. Selecciona ese inventario en el archivo local anterior para preparar un plan cifrado de rutas/checkpoints. La comunicación y entrega se coordinan por WhatsApp externo.</p>
      <Button variant="secondary" disabled={!file || !encrypted || !valid} onClick={async () => { try { await backup.prepareCleanupFile(file, password); } finally { setPassword(''); setRepeat(''); } }}>Preparar eliminación · dry-run local (0 escrituras)</Button>
      <p className="text-xs">Para revisar después de una limpieza manual, selecciona el plan dry-run y vuelve a introducir su contraseña. La lectura usa 1–2 escrituras de permiso temporal y 0 de negocio; puede quedar sin verificar por Rules o límites.</p>
      <Button variant="secondary" disabled={!file || !consent} onClick={async () => { try { await backup.verifyCleanup(file, password); } finally { setPassword(''); setRepeat(''); } }}>Verificar rutas previamente inventariadas</Button>
      <Button variant="danger" disabled>Ejecutar eliminación · deshabilitado</Button>
    </fieldset>
    {backup.result?.cleanupPlan && <div role="status" className="space-y-2 rounded-xl bg-warning-soft p-4 text-sm text-warning"><strong>Dry-run preparado: {backup.result.cleanupPlan.paths.length} rutas candidatas, sin ejecutar.</strong><ul className="list-disc pl-5">{backup.result.cleanupPlan.blockers.map(reason => <li key={reason}>{reason}</li>)}</ul></div>}
    {backup.result?.cleanupVerification && <div role="status" className="rounded-xl bg-warning-soft p-4 text-sm text-warning">Comprobación puntual: {backup.result.cleanupVerification.paths.filter(path => path.status === 'present').length} presentes; {backup.result.cleanupVerification.paths.filter(path => path.status === 'absent-at-read').length} ausentes en esta lectura; {backup.result.cleanupVerification.paths.filter(path => ['unverifiable', 'foreign-unverified'].includes(path.status)).length} sin verificar; {backup.result.cleanupVerification.notRead} sin leer. No certifica baja completa. Escrituras de negocio: 0; permisos temporales: {backup.result.accessControlWrites}.</div>}
    {backup.progress && <p role="status">Leyendo {backup.progress.collection}: {backup.progress.count} documentos.</p>}
    {backup.error && <p role="alert">{backup.error}</p>}
    {backup.result && <div role="status" className="space-y-3 rounded-2xl border border-finance-line bg-success-soft p-4">
      <p>{backup.result.filename ? `Descarga solicitada: ${backup.result.filename}` : backup.result.cleanupVerification ? 'Verificación remota de rutas conocidas finalizada; no se eliminó ningún dato.' : 'Integridad local verificada; no se restauró ningún dato.'} {backup.result.filename || backup.result.cleanupVerification ? `Escrituras de negocio: 0. Escrituras de permiso temporal: ${backup.result.accessControlWrites}.` : 'Escrituras: 0.'}</p>
      <p>{backup.result.manifest.partial ? 'EXPORTACIÓN PARCIAL' : backup.result.summary ? 'Resumen de las secciones seleccionadas; consulta el alcance del Excel.' : 'Alcance declarado leído; consultar exclusiones y advertencias.'}</p>
      <ul className="list-disc space-y-1 break-words pl-5 text-xs">{backup.result.manifest.sections.map(section => <li key={section.name}>{section.name}: {section.count} · {section.status} {section.warning ?? ''}</li>)}</ul>
      <ul className="list-disc space-y-1 break-words pl-5 text-xs">{backup.result.manifest.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
    </div>}
    <div aria-label="Baja administrativa" className="space-y-3 rounded-2xl border border-warning/20 bg-warning-soft/40 p-4">
      <h4 className="font-bold text-warning">Eliminar negocio</h4>
      <Button type="button" disabled>Purga no habilitada: inventario completo sin verificar</Button>
      <p>Exportar e inventariar no ejecuta ni autoriza eliminaciones. No hay borrado automático, cascada simulada ni restauración.</p>
      <details className="rounded-xl border border-line bg-panel p-3"><summary className="min-h-11 font-semibold">Procedimiento supervisado pendiente de autorización independiente</summary><ol className="list-decimal space-y-2 pl-5">
        <li>Confirmar por el canal externo el negocio exacto y la conservación requerida; revisar con el propietario antes de suspender nuevas operaciones.</li>
        <li>Guardar exportación cifrada y verificar checksums; extraer pendientes/fotos con consentimiento en cada dispositivo y cuenta que los conserve.</li>
        <li>Un operador humano debe completar el inventario recursivo en Firebase Console, incluyendo subcolecciones de padres ausentes y referencias huérfanas. Este inventario web es parcial.</li>
        <li>Solo después de una autorización de eliminación separada: planificar rutas y conteos por negocio, registrar cada lote/checkpoint y verificar las rutas pendientes al reanudar. Cuentas Auth requieren revisión humana independiente; no pueden borrarse desde este cliente.</li>
        <li>Verificar conteos finales y que otros negocios permanezcan intactos. No se declara una baja cerrada desde esta herramienta.</li>
      </ol></details>
    </div>
    {backup.busy && <Button onClick={backup.cancel}>Cancelar lectura</Button>}
    {onClose && <Button variant="secondary" disabled={backup.busy} onClick={onClose}>Cerrar exportador</Button>}
  </Card>;
}
