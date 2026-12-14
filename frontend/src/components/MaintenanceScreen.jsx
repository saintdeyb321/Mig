import { Button, Card, FullscreenState } from "../shared/ui";
import { brand } from '../config/brand';
// src/components/MaintenanceScreen.jsx
import React from 'react';
export default function MaintenanceScreen({
  message
}) {
  return <FullscreenState>
      <Card className="nebula-light grid w-full max-w-lg gap-4 border-sidebar-active-line/55 bg-linear-to-b from-panel to-primary-soft/55 p-6 text-center shadow-float" as="div">

        {/* Sección de medios (GIF) */}
        <div className="flex justify-center">
          <img src="/img/Mantenimiento.gif" alt="Mantenimiento en progreso" className="w-full max-w-52 rounded-xl object-contain" />
        </div>

        {/* Título más amigable y con el color de la marca */}
        <h1 className="text-accent mb-4 mt-2.5">
          Actualizando {brand.name}
        </h1>

        {/* Mensaje fijo: Corto, directo y tranquilizador */}
        <p className="text-lg text-ink leading-relaxed mb-2.5">
          Estamos actualizando el sistema. Vuelve a comprobar el acceso en unos momentos.
        </p>

        {/* Mensaje dinámico de Firebase (Solo se muestra si escribiste algo) */}
        {message && <p className="text-base text-primary font-semibold p-2.5 bg-accent-soft rounded-xl">
            💬 {message}
          </p>}

        {/* Footer sutil */}
        <p className="text-sm text-muted">Gracias por tu paciencia. Regresamos en unos minutos.</p>

        {/* Botón centralizado */}
        <Button onClick={() => window.location.reload()} type="button" variant="secondary">
          Revisar si ya volvió
        </Button>
      </Card>
    </FullscreenState>;
}
