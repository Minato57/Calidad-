/// <reference types="node" />
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';

import { AppDataSource } from '../../../../config/datasource';

// Sin BD: el AdminRepository pide repositorios en su constructor.
const getRepositoryOriginal = AppDataSource.getRepository;
(AppDataSource as any).getRepository = () => ({});
after(() => { (AppDataSource as any).getRepository = getRepositoryOriginal; });

import { AdminService } from './admin.service';

type Llamada = { metodo: string; args: any[] };

function crearServicio(overrides: Record<string, any> = {}) {
    const llamadas: Llamada[] = [];
    const base: Record<string, any> = {
        cancelacionMasiva: async () => ({ afectadas: 0, pacientesNotificados: 0 }),
        existeEspecialidadPorNombre: async () => false,
        crearEspecialidad: async () => ({ id: 10 }),
        guardarConfiguracion: async () => undefined,
        obtenerConfiguracion: async () => null,
        correoOdniExiste: async () => false,
        crearUsuarioAdmision: async () => ({ id_usuario: 55 }),
        listarEspecialidades: async () => [],
        listarUsuariosAdmision: async () => [],
        existeEspecialidadActiva: async () => true,
        crearMedico: async () => ({ id_medico: 7 }),
        crearCuentaMedico: async () => ({ id_usuario: 99 }),
        obtenerMedico: async () => null,
        medicoTieneCuenta: async () => false,
        listarMedicos: async () => [],
        programarEspecialidad: async () => ({ ok: true, origen: 'esp' }),
        programarMedico: async () => ({ ok: true, origen: 'med' }),
        cancelarProgramacionEspecialidad: async () => ({ ok: true, origen: 'cancel-esp' }),
        cancelarProgramacionMedico: async () => ({ ok: true, origen: 'cancel-med' }),
        ...overrides,
    };
    const repo: Record<string, any> = {};
    for (const [k, fn] of Object.entries(base)) {
        repo[k] = async (...args: any[]) => { llamadas.push({ metodo: k, args }); return fn(...args); };
    }
    const svc = new AdminService();
    (svc as any).repo = repo;
    return { svc, llamadas };
}

function fechaRelativa(dias: number): string {
    const d = new Date();
    d.setDate(d.getDate() + dias);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---------------- Cancelación masiva ----------------
test('cancelarMasivo: rechaza una fecha pasada (ayer) con 400 sin tocar el repositorio', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.cancelarMasivo(1, { fecha: fechaRelativa(-1), id_especialidad: 2, motivo: 'x' } as any);
    assert.deepEqual(r, { ok: false, status: 400, mensaje: 'No se pueden cancelar citas de una fecha pasada' });
    assert.equal(llamadas.length, 0);
});

test('cancelarMasivo: valor límite hoy es válido y sin citas devuelve 404', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.cancelarMasivo(1, { fecha: fechaRelativa(0), id_especialidad: 2, motivo: '  Feriado  ' } as any);
    assert.equal(r.ok, false);
    assert.equal((r as any).status, 404);
    assert.deepEqual(llamadas[0].args[0], { fecha: fechaRelativa(0), idEspecialidad: 2, motivo: 'Feriado', creadoPor: 1 });
});

test('cancelarMasivo: con citas afectadas devuelve el resumen de cancelación', async () => {
    const { svc } = crearServicio({ cancelacionMasiva: async () => ({ afectadas: 4, pacientesNotificados: 3 }) });
    const r = await svc.cancelarMasivo(9, { fecha: fechaRelativa(5), id_especialidad: 1, motivo: 'Mantenimiento' } as any);
    assert.equal(r.ok, true);
    assert.equal((r as any).afectadas, 4);
    assert.equal((r as any).citas_canceladas, 4);
    assert.equal((r as any).pacientes_notificados, 3);
});

// ---------------- Especialidades ----------------
test('crearEspecialidad: rechaza nombre duplicado', async () => {
    const { svc, llamadas } = crearServicio({ existeEspecialidadPorNombre: async () => true });
    const r = await svc.crearEspecialidad({ nombre: 'Pediatría' } as any);
    assert.deepEqual(r, { ok: false, mensaje: 'Ya existe una especialidad con ese nombre' });
    assert.ok(!llamadas.some(l => l.metodo === 'crearEspecialidad'));
});

test('crearEspecialidad: usa valores por defecto para descripción y requiere_datos_menor', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.crearEspecialidad({ nombre: 'Cardiología' } as any);
    assert.deepEqual(r, { ok: true, mensaje: 'Cambios realizados efectivamente', id: 10 });
    assert.deepEqual(llamadas.find(l => l.metodo === 'crearEspecialidad')!.args, ['Cardiología', '', false]);
});

test('crearEspecialidad: respeta descripción y requiere_datos_menor enviados', async () => {
    const { svc, llamadas } = crearServicio();
    await svc.crearEspecialidad({ nombre: 'Pediatría', descripcion: 'Niños', requiere_datos_menor: true } as any);
    assert.deepEqual(llamadas.find(l => l.metodo === 'crearEspecialidad')!.args, ['Pediatría', 'Niños', true]);
});

test('listarEspecialidades / listarUsuariosAdmision / listarMedicos devuelven total y lista', async () => {
    const { svc } = crearServicio({
        listarEspecialidades: async () => [{ id: 1 }, { id: 2 }],
        listarUsuariosAdmision: async () => [{ id: 1 }],
        listarMedicos: async () => [],
    });
    assert.deepEqual(await svc.listarEspecialidades(), { ok: true, total: 2, especialidades: [{ id: 1 }, { id: 2 }] });
    assert.deepEqual(await svc.listarUsuariosAdmision(), { ok: true, total: 1, usuarios: [{ id: 1 }] });
    assert.deepEqual(await svc.listarMedicos(), { ok: true, total: 0, medicos: [] });
});

// ---------------- Sanciones / cancelaciones ----------------
test('configurarSanciones: guarda ambas claves como texto y devuelve la configuración', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.configurarSanciones({ limite_inasistencias: 4, dias_suspension: 7 } as any);
    assert.equal(r.ok, true);
    assert.deepEqual(r.configuracion, { limite_inasistencias: 4, dias_suspension: 7 });
    assert.deepEqual(llamadas.map(l => l.args.slice(0, 2)), [['limite_inasistencias', '4'], ['dias_suspension', '7']]);
});

test('obtenerSanciones: sin configuración usa valores por defecto (3 y 3)', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.obtenerSanciones(), { ok: true, configuracion: { limite_inasistencias: 3, dias_suspension: 3 } });
});

test('obtenerSanciones: convierte a número los valores guardados', async () => {
    const valores: Record<string, string> = { limite_inasistencias: '5', dias_suspension: '10' };
    const { svc } = crearServicio({ obtenerConfiguracion: async (k: string) => ({ valor: valores[k] }) });
    assert.deepEqual(await svc.obtenerSanciones(), { ok: true, configuracion: { limite_inasistencias: 5, dias_suspension: 10 } });
});

test('configurarCancelaciones: guarda límite y días de suspensión', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.configurarCancelaciones({ limite_cancelaciones: 2, dias_suspension_cancelaciones: 20 });
    assert.deepEqual(r.configuracion, { limite_cancelaciones: 2, dias_suspension_cancelaciones: 20 });
    assert.deepEqual(llamadas.map(l => l.args.slice(0, 2)), [['limite_cancelaciones', '2'], ['dias_suspension_cancelaciones', '20']]);
});

test('obtenerCancelaciones: valores por defecto 3 y 15 cuando no hay configuración', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.obtenerCancelaciones(), { ok: true, configuracion: { limite_cancelaciones: 3, dias_suspension_cancelaciones: 15 } });
});

test('obtenerCancelaciones: usa los valores guardados', async () => {
    const valores: Record<string, string> = { limite_cancelaciones: '1', dias_suspension_cancelaciones: '30' };
    const { svc } = crearServicio({ obtenerConfiguracion: async (k: string) => ({ valor: valores[k] }) });
    assert.deepEqual(await svc.obtenerCancelaciones(), { ok: true, configuracion: { limite_cancelaciones: 1, dias_suspension_cancelaciones: 30 } });
});

// ---------------- Cuenta de admisión ----------------
test('crearUsuarioAdmision: rechaza correo o DNI ya registrados', async () => {
    const { svc, llamadas } = crearServicio({ correoOdniExiste: async () => true });
    const r = await svc.crearUsuarioAdmision({ correo: 'a@b.pe', dni: '12345678', contrasena: 'x' } as any);
    assert.deepEqual(r, { ok: false, mensaje: 'El correo o DNI ya están registrados' });
    assert.ok(!llamadas.some(l => l.metodo === 'crearUsuarioAdmision'));
});

test('crearUsuarioAdmision: guarda la contraseña hasheada con bcrypt (nunca en texto plano)', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.crearUsuarioAdmision({
        correo: 'adm@cs.pe', dni: '87654321', contrasena: 'Secreta123', nombres: 'Ana', apellidos: 'Paz', telefono: '999',
    } as any);
    assert.deepEqual(r, { ok: true, mensaje: 'Cuenta de admisión creada exitosamente', id_usuario: 55 });
    const enviado = llamadas.find(l => l.metodo === 'crearUsuarioAdmision')!.args[0];
    assert.notEqual(enviado.contrasenaHash, 'Secreta123');
    assert.ok(await bcrypt.compare('Secreta123', enviado.contrasenaHash));
    assert.equal(enviado.correo, 'adm@cs.pe');
});

// ---------------- Médicos ----------------
test('crearMedico: rechaza especialidad inexistente o inactiva', async () => {
    const { svc } = crearServicio({ existeEspecialidadActiva: async () => false });
    const r = await svc.crearMedico({ id_especialidad: 1, nombres: 'A', apellidos: 'B' } as any);
    assert.deepEqual(r, { ok: false, mensaje: 'La especialidad no existe o está inactiva' });
});

test('crearMedico: sin correo registra solo el médico (nombres recortados)', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.crearMedico({ id_especialidad: 3, nombres: '  Luis ', apellidos: ' Rojas  ' } as any);
    assert.deepEqual(r, { ok: true, mensaje: 'Médico registrado correctamente', id_medico: 7 });
    assert.deepEqual(llamadas.find(l => l.metodo === 'crearMedico')!.args[0], { nombres: 'Luis', apellidos: 'Rojas', id_especialidad: 3 });
    assert.ok(!llamadas.some(l => l.metodo === 'correoOdniExiste' || l.metodo === 'crearCuentaMedico'));
});

test('crearMedico: con correo duplicado no crea el médico (sin registros a medias)', async () => {
    const { svc, llamadas } = crearServicio({ correoOdniExiste: async () => true });
    const r = await svc.crearMedico({ id_especialidad: 3, nombres: 'L', apellidos: 'R', correo: 'm@cs.pe', dni: '1' } as any);
    assert.deepEqual(r, { ok: false, mensaje: 'El correo o DNI ya están registrados' });
    assert.ok(!llamadas.some(l => l.metodo === 'crearMedico'));
});

test('crearMedico: con correo crea médico y cuenta; cmp vacío y teléfono ausente se normalizan', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.crearMedico({
        id_especialidad: 3, nombres: ' L ', apellidos: ' R ', correo: 'm@cs.pe', dni: '11112222', contrasena: 'Clave123', cmp: '   ',
    } as any);
    assert.deepEqual(r, { ok: true, mensaje: 'Médico y cuenta de acceso creados correctamente', id_medico: 7, id_usuario: 99 });
    const cuenta = llamadas.find(l => l.metodo === 'crearCuentaMedico')!.args[0];
    assert.equal(cuenta.id_medico, 7);
    assert.equal(cuenta.telefono, '');
    assert.equal(cuenta.cmp, null);
    assert.equal(cuenta.nombres, 'L');
    assert.ok(await bcrypt.compare('Clave123', cuenta.contrasenaHash));
});

test('crearMedico: con correo conserva teléfono y cmp recortado', async () => {
    const { svc, llamadas } = crearServicio();
    await svc.crearMedico({
        id_especialidad: 3, nombres: 'L', apellidos: 'R', correo: 'm@cs.pe', dni: '1', contrasena: 'c', cmp: ' 12345 ', telefono: '987',
    } as any);
    const cuenta = llamadas.find(l => l.metodo === 'crearCuentaMedico')!.args[0];
    assert.equal(cuenta.cmp, '12345');
    assert.equal(cuenta.telefono, '987');
});

test('crearCuentaMedico: médico inexistente', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.crearCuentaMedico({ id_medico: 1 } as any), { ok: false, mensaje: 'El médico no existe' });
});

const medicoExistente = { id_medico: 4, id_especialidad: 2, nombres: 'Rosa', apellidos: 'Díaz' };

test('crearCuentaMedico: el médico ya tiene cuenta', async () => {
    const { svc } = crearServicio({ obtenerMedico: async () => medicoExistente, medicoTieneCuenta: async () => true });
    assert.deepEqual(await svc.crearCuentaMedico({ id_medico: 4 } as any), { ok: false, mensaje: 'Este médico ya tiene una cuenta de acceso' });
});

test('crearCuentaMedico: correo o DNI ya registrados', async () => {
    const { svc } = crearServicio({ obtenerMedico: async () => medicoExistente, correoOdniExiste: async () => true });
    assert.deepEqual(
        await svc.crearCuentaMedico({ id_medico: 4, correo: 'x@y.pe', dni: '1' } as any),
        { ok: false, mensaje: 'El correo o DNI ya están registrados' },
    );
});

test('crearCuentaMedico: crea la cuenta usando los datos del médico registrado', async () => {
    const { svc, llamadas } = crearServicio({ obtenerMedico: async () => medicoExistente });
    const r = await svc.crearCuentaMedico({ id_medico: 4, correo: 'r@cs.pe', dni: '2', contrasena: 'Abc12345', telefono: '9', cmp: ' 777 ' } as any);
    assert.deepEqual(r, { ok: true, mensaje: 'Cuenta de acceso creada correctamente', id_usuario: 99 });
    const cuenta = llamadas.find(l => l.metodo === 'crearCuentaMedico')!.args[0];
    assert.equal(cuenta.nombres, 'Rosa');
    assert.equal(cuenta.id_especialidad, 2);
    assert.equal(cuenta.cmp, '777');
});

test('crearCuentaMedico: sin cmp lo guarda como null', async () => {
    const { svc, llamadas } = crearServicio({ obtenerMedico: async () => medicoExistente });
    await svc.crearCuentaMedico({ id_medico: 4, correo: 'r@cs.pe', dni: '2', contrasena: 'a', telefono: '9' } as any);
    assert.equal(llamadas.find(l => l.metodo === 'crearCuentaMedico')!.args[0].cmp, null);
});

// ---------------- Programación (delegación) ----------------
test('programar y cancelar programación delegan al repositorio con los parámetros correctos', async () => {
    const { svc, llamadas } = crearServicio();
    const dto = { id: 5, accion: 'INHABILITAR', fecha: '2030-01-01' } as any;
    assert.deepEqual(await svc.programarEspecialidad(dto), { ok: true, origen: 'esp' });
    assert.deepEqual(await svc.programarMedico(dto), { ok: true, origen: 'med' });
    assert.deepEqual(await svc.cancelarProgramacionEspecialidad(5, 'HABILITAR'), { ok: true, origen: 'cancel-esp' });
    assert.deepEqual(await svc.cancelarProgramacionMedico(6, 'INHABILITAR'), { ok: true, origen: 'cancel-med' });
    assert.deepEqual(llamadas.map(l => [l.metodo, ...l.args]), [
        ['programarEspecialidad', 5, 'INHABILITAR', '2030-01-01'],
        ['programarMedico', 5, 'INHABILITAR', '2030-01-01'],
        ['cancelarProgramacionEspecialidad', 5, 'HABILITAR'],
        ['cancelarProgramacionMedico', 6, 'INHABILITAR'],
    ]);
});
