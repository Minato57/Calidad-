// =================================================================
// Configuración central de rutas de toda la aplicación.
//
// Estructura:
//   /login, /registro              → públicas
//   /paciente/*                    → solo PACIENTE
//   /admision/*                    → solo ADMISION (+ ADMIN supervisión)
//   /admin/*                       → solo ADMIN
// =================================================================
import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

import { ProtectedRoute } from './ProtectedRoute';
import { useAuth } from '../auth/useAuth';

// Páginas públicas
const Login    = lazy(() => import('../pages/public/Login').then(m => ({ default: m.Login })));
const Registro = lazy(() => import('../pages/public/Registro').then(m => ({ default: m.Registro })));

// Páginas paciente
const DashboardPaciente = lazy(() => import('../pages/paciente/Dashboard').then(m => ({ default: m.Dashboard })));
const Reservar          = lazy(() => import('../pages/paciente/Reservar').then(m => ({ default: m.Reservar })));
const MisCitas          = lazy(() => import('../pages/paciente/MisCitas').then(m => ({ default: m.MisCitas })));
const Perfil            = lazy(() => import('../pages/paciente/Perfil').then(m => ({ default: m.Perfil })));

// Páginas admisión
const CitasHoy = lazy(() => import('../pages/admision/CitasHoy').then(m => ({ default: m.CitasHoy })));

// Páginas médico
const MisPacientes = lazy(() => import('../pages/medico/MisPacientes').then(m => ({ default: m.MisPacientes })));

// Páginas admin
const Especialidades      = lazy(() => import('../pages/admin/Especialidades').then(m => ({ default: m.Especialidades })));
const Sanciones           = lazy(() => import('../pages/admin/Sanciones').then(m => ({ default: m.Sanciones })));
const Cancelaciones       = lazy(() => import('../pages/admin/Cancelaciones').then(m => ({ default: m.Cancelaciones })));
const CancelacionMasiva   = lazy(() => import('../pages/admin/CancelacionMasiva').then(m => ({ default: m.CancelacionMasiva })));
const CuentasAdmision     = lazy(() => import('../pages/admin/CuentasAdmision').then(m => ({ default: m.CuentasAdmision })));
const CorreosNotificacion = lazy(() => import('../pages/admin/CorreosNotificacion').then(m => ({ default: m.CorreosNotificacion })));
const Reportes            = lazy(() => import('../pages/admin/Reportes').then(m => ({ default: m.Reportes })));

const CargandoRuta = () => (
    <div role="status" aria-live="polite" className="min-h-screen flex items-center justify-center bg-smoke text-ink-soft text-sm font-medium">
        Cargando...
    </div>
);

// Mapa de redirección por rol (la misma que en ProtectedRoute)
const RUTA_POR_ROL = {
    PACIENTE:  '/paciente/inicio',
    ADMISION:  '/admision/citas-hoy',
    ADMIN:     '/admin/especialidades',
    MEDICO:    '/medico/pacientes',
} as const;

/**
 * Componente raíz que decide a dónde mandar al usuario cuando
 * entra a "/" según si está logueado y qué rol tiene.
 */
const RedireccionRaiz = () => {
    const { isAuthenticated, user, cargando } = useAuth();
    if (cargando) {
        return null;
    }
    if (!isAuthenticated || !user) {
        return <Navigate to="/login" replace />;
    }
    return <Navigate to={RUTA_POR_ROL[user.rol]} replace />;
};

export const AppRouter = () => {
    return (
        <BrowserRouter>
            <Suspense fallback={<CargandoRuta />}>
                <Routes>
                    {/* Raíz: redirige según contexto */}
                    <Route path="/" element={<RedireccionRaiz />} />

                    {/* ============== PÚBLICAS ============== */}
                    <Route path="/login"    element={<Login />} />
                    <Route path="/registro" element={<Registro />} />

                    {/* ============== PACIENTE ============== */}
                    <Route
                        path="/paciente/inicio"
                        element={
                            <ProtectedRoute roles={['PACIENTE']}>
                                <DashboardPaciente />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/paciente/reservar"
                        element={
                            <ProtectedRoute roles={['PACIENTE']}>
                                <Reservar />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/paciente/mis-citas"
                        element={
                            <ProtectedRoute roles={['PACIENTE']}>
                                <MisCitas />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/paciente/perfil"
                        element={
                            <ProtectedRoute roles={['PACIENTE']}>
                                <Perfil />
                            </ProtectedRoute>
                        }
                    />

                    {/* ============== ADMISIÓN ============== */}
                    <Route
                        path="/admision/citas-hoy"
                        element={
                            <ProtectedRoute roles={['ADMISION', 'ADMIN']}>
                                <CitasHoy />
                            </ProtectedRoute>
                        }
                    />

                    {/* ============== MÉDICO ============== */}
                    <Route
                        path="/medico/pacientes"
                        element={
                            <ProtectedRoute roles={['MEDICO']}>
                                <MisPacientes />
                            </ProtectedRoute>
                        }
                    />

                    {/* ============== ADMIN ============== */}
                    <Route
                        path="/admin/especialidades"
                        element={
                            <ProtectedRoute roles={['ADMIN']}>
                                <Especialidades />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/admin/sanciones"
                        element={
                            <ProtectedRoute roles={['ADMIN']}>
                                <Sanciones />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/admin/cancelaciones"
                        element={
                            <ProtectedRoute roles={['ADMIN']}>
                                <Cancelaciones />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/admin/cancelacion"
                        element={
                            <ProtectedRoute roles={['ADMIN']}>
                                <CancelacionMasiva />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/admin/cuentas-admision"
                        element={
                            <ProtectedRoute roles={['ADMIN']}>
                                <CuentasAdmision />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/admin/correos"
                        element={
                            <ProtectedRoute roles={['ADMIN']}>
                                <CorreosNotificacion />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/admin/reportes"
                        element={
                            <ProtectedRoute roles={['ADMIN']}>
                                <Reportes />
                            </ProtectedRoute>
                        }
                    />

                    {/* Catch-all: cualquier ruta no definida vuelve a raíz */}
                    <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
            </Suspense>
        </BrowserRouter>
    );
};