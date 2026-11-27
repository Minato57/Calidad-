/// <reference types="node" />
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

// Secreto SOLO para pruebas (>= 32 bytes)
process.env.JWT_SECRET = 'test-secret-solo-para-pruebas-unitarias-0123456789';

import { AppDataSource } from '../../../../config/datasource';
import { AuthService } from './auth.service';

const ds = AppDataSource as any;
const originalGetRepository = ds.getRepository;
before(() => { ds.getRepository = () => ({}); });
after(() => { ds.getRepository = originalGetRepository; });

const CLAVE = 'Secreta123';
let HASH = '';
before(async () => { HASH = await bcrypt.hash(CLAVE, 4); });

const pad = (n: number) => String(n).padStart(2, '0');
const haceDias = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function usuario(over: any = {}) {
    return { id_usuario: 4, correo: 'ana@x.pe', contrasena: HASH, nombres: 'Ana', apellidos: 'Pérez', rol: 'PACIENTE', cuenta_bloqueada: false, fecha_bloqueo: null, inasistencias: 0, cancelaciones: 0, ...over };
}

function crearServicio(user: any, config: Record<string, string> = {}) {
    const llamadas: Record<string, any[]> = {};
    const reg = (n: string, ...a: any[]) => { (llamadas[n] ??= []).push(a); };
    const repo = {
        findCredentials: async (c: string) => { reg('findCredentials', c); return user; },
        obtenerConfiguracion: async (k: string) => { reg('config', k); return config[k] ?? null; },
        desbloquearCuenta: async (id: number) => reg('desbloquear', id),
    };
    const sesiones = {
        crear: async (id: number) => { reg('crearSesion', id); return 'jti-123'; },
        revocar: async (...a: any[]) => reg('revocar', ...a),
    };
    const svc = new AuthService();
    Object.assign(svc as any, { repo, sesiones });
    return { svc, llamadas };
}

test('login con correo inexistente devuelve CREDENCIALES', async () => {
    const { svc } = crearServicio(null);
    assert.deepEqual(await svc.login({ correo: 'no@x.pe', contrasena: CLAVE } as any), { ok: false, motivo: 'CREDENCIALES', mensaje: 'Correo o contraseña incorrectos' });
});

test('login con contraseña incorrecta devuelve CREDENCIALES', async () => {
    const { svc, llamadas } = crearServicio(usuario());
    const r = await svc.login({ correo: 'ana@x.pe', contrasena: 'otra' } as any);
    assert.equal(r.ok, false);
    assert.equal((r as any).motivo, 'CREDENCIALES');
    assert.equal(llamadas.crearSesion, undefined);
});

test('login exitoso abre sesión y firma token con id, rol y jti', async () => {
    const { svc, llamadas } = crearServicio(usuario());
    const r = await svc.login({ correo: 'ana@x.pe', contrasena: CLAVE } as any);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.id_usuario, 4);
    assert.equal(r.rol, 'PACIENTE');
    assert.equal(r.nombres, 'Ana');
    assert.deepEqual(llamadas.crearSesion, [[4]]);
    const p = jwt.verify(r.token, process.env.JWT_SECRET!) as jwt.JwtPayload;
    assert.equal(p.id, 4);
    assert.equal(p.jti, 'jti-123');
});

test('cuenta bloqueada sin fecha de bloqueo: BLOQUEADA, contactar admisión', async () => {
    const { svc } = crearServicio(usuario({ cuenta_bloqueada: true }));
    const r = await svc.login({ correo: 'ana@x.pe', contrasena: CLAVE } as any);
    assert.deepEqual(r, { ok: false, motivo: 'BLOQUEADA', mensaje: 'Tu cuenta está suspendida. Contacta a admisión.' });
});

test('suspensión vigente por inasistencias (por defecto 15 días) informa días restantes', async () => {
    const { svc, llamadas } = crearServicio(usuario({ cuenta_bloqueada: true, inasistencias: 3, fecha_bloqueo: haceDias(5) }));
    const r = await svc.login({ correo: 'ana@x.pe', contrasena: CLAVE } as any);
    assert.equal((r as any).motivo, 'BLOQUEADA');
    assert.equal((r as any).mensaje, 'Tu cuenta está suspendida por inasistencias. Podrás ingresar en 10 día(s).');
    assert.ok(llamadas.config.some(([k]) => k === 'dias_suspension'));
});

test('suspensión por cancelaciones usa dias_suspension_cancelaciones configurado', async () => {
    const { svc } = crearServicio(
        usuario({ cuenta_bloqueada: true, inasistencias: 0, cancelaciones: 2, fecha_bloqueo: haceDias(1) }),
        { limite_cancelaciones: '2', limite_inasistencias: '3', dias_suspension_cancelaciones: '7' },
    );
    const r = await svc.login({ correo: 'ana@x.pe', contrasena: CLAVE } as any);
    assert.equal((r as any).mensaje, 'Tu cuenta está suspendida por cancelaciones de último momento. Podrás ingresar en 6 día(s).');
});

test('suspensión cumplida (justo en el límite) desbloquea y permite el ingreso', async () => {
    const { svc, llamadas } = crearServicio(usuario({ cuenta_bloqueada: true, inasistencias: 3, fecha_bloqueo: haceDias(15) }));
    const r = await svc.login({ correo: 'ana@x.pe', contrasena: CLAVE } as any);
    assert.equal(r.ok, true);
    assert.deepEqual(llamadas.desbloquear, [[4]]);
});

test('un día antes de cumplir la suspensión sigue bloqueada (1 día restante)', async () => {
    const { svc } = crearServicio(usuario({ cuenta_bloqueada: true, fecha_bloqueo: haceDias(14) }));
    const r = await svc.login({ correo: 'ana@x.pe', contrasena: CLAVE } as any);
    assert.match((r as any).mensaje, /en 1 día\(s\)/);
});

test('logout revoca la sesión del token', async () => {
    const { svc, llamadas } = crearServicio(null);
    assert.deepEqual(await svc.logout(4, 'jti-123'), { ok: true, mensaje: 'Sesión cerrada correctamente' });
    assert.deepEqual(llamadas.revocar, [[4, 'jti-123']]);
});
