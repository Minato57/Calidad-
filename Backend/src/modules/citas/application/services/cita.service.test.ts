/// <reference types="node" />
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';
import { CitaService } from './cita.service';
import { ErrorNegocio } from '../../../../shared/db/transaccion';

// ---------- Aislamiento de BD: getRepository / transaction falsos ----------
const ds = AppDataSource as any;
const originales = { getRepository: ds.getRepository, transaction: ds.transaction };
const TX = { esTx: true };
before(() => {
    ds.getRepository = () => ({});
    ds.transaction = async (cb: any) => cb(TX);
});
after(() => {
    ds.getRepository = originales.getRepository;
    ds.transaction = originales.transaction;
});

// ---------- Utilidades de fechas (hora local) ----------
const pad = (n: number) => String(n).padStart(2, '0');
const fechaStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const horaStr = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** Próximo día laborable (lun-sáb) a partir de mañana + offset. */
function diaLaborableFuturo(offset = 2): string {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    while (d.getDay() === 0) d.setDate(d.getDate() + 1);
    return fechaStr(d);
}
const FECHA_OK = diaLaborableFuturo();
const HORA_OK = '09:00:00';

// ---------- Fakes ----------
function crearFakes(over: Partial<Record<string, any>> = {}) {
    const llamadas: Record<string, any[]> = {};
    const reg = (n: string, ...a: any[]) => { (llamadas[n] ??= []).push(a); };

    const citaRepo = {
        obtenerEstadoUsuario: async () => null,
        obtenerConfig: async (_k: string) => null as string | null,
        desbloquearCuenta: async (id: number) => reg('desbloquearCuenta', id),
        usuarioYaTieneCitaEn: async (..._a: any[]) => false,
        save: async (c: any, tx: any) => { reg('save', c, tx); return { ...c, id_cita: 55 }; },
        findDetalladasByUsuario: async () => [{ id_cita: 1 }],
        contadoresPorUsuario: async () => ({ reservadas: 2 }),
        listarTodas: async () => [{ id_cita: 1 }, { id_cita: 2 }],
        findById: async () => null as any,
        obtenerFechaHoraDeCita: async () => null as any,
        cancelar: async () => true,
        incrementarCancelaciones: async () => 1,
        bloquearPorCancelaciones: async (id: number) => reg('bloquear', id),
        crearNotificacion: async (...a: any[]) => reg('crearNotificacion', ...a),
        ...over.citaRepo,
    };
    const especialidadRepo = {
        findActivas: async () => [{ id_especialidad: 1 }],
        findById: async () => ({ id_especialidad: 1, requiere_datos_menor: false }) as any,
        ...over.especialidadRepo,
    };
    const horarioRepo = {
        tomarHorario: async (...a: any[]) => { reg('tomarHorario', ...a); return 99; },
        ...over.horarioRepo,
    };
    const horarioVirtualRepo = {
        obtenerSlots: async () => ({ ok: true, medico: { id_medico: 3 }, slots: [{ hora: HORA_OK, disponible: true }, { hora: '10:00:00', disponible: false }] }) as any,
        obtenerCalendario: async () => ({ ok: true, dias: [{ fecha: FECHA_OK }] }),
        listarMedicosDeEspecialidad: async () => [{ id_medico: 3 }],
        ...over.horarioVirtualRepo,
    };
    const familiarRepo = { perteneceATutor: async () => true, ...over.familiarRepo };
    const pagoService = {
        validarParaReserva: async () => ({ ok: true }) as any,
        confirmarCobro: async (...a: any[]) => reg('confirmarCobro', ...a),
        montoPagadoDeCita: async () => null as number | null,
        ...over.pagoService,
    };
    return { citaRepo, especialidadRepo, horarioRepo, horarioVirtualRepo, familiarRepo, pagoService, llamadas };
}

function crearServicio(over: Partial<Record<string, any>> = {}) {
    const f = crearFakes(over);
    const svc = new CitaService();
    Object.assign(svc as any, {
        citaRepo: f.citaRepo, especialidadRepo: f.especialidadRepo, horarioRepo: f.horarioRepo,
        horarioVirtualRepo: f.horarioVirtualRepo, familiarRepo: f.familiarRepo, pagoService: f.pagoService,
    });
    return { svc, ...f };
}

const dataBase = () => ({ fecha: FECHA_OK, hora: HORA_OK, id_especialidad: 1, id_medico: 3, motivo: 'control' }) as any;

// ================= Consultas simples =================
test('listarEspecialidades devuelve las especialidades activas', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.listarEspecialidades(), { ok: true, especialidades: [{ id_especialidad: 1 }] });
});

test('listarHorariosDisponibles: ok devuelve médico y slots; error devuelve el motivo', async () => {
    const { svc } = crearServicio();
    const r = await svc.listarHorariosDisponibles(FECHA_OK, 3);
    assert.equal(r.ok, true);
    assert.equal((r as any).horarios.length, 2);

    const { svc: svc2 } = crearServicio({ horarioVirtualRepo: { obtenerSlots: async () => ({ ok: false, motivo: 'Día no laborable' }) } });
    assert.deepEqual(await svc2.listarHorariosDisponibles(FECHA_OK, 3), { ok: false, mensaje: 'Día no laborable' });
});

test('obtenerCalendario devuelve los días del mes', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.obtenerCalendario(2026, 12, 3), { ok: true, dias: [{ fecha: FECHA_OK }] });
});

test('historial, contadores, listarTodas y médicos por especialidad', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.historialPaciente(1), { ok: true, citas: [{ id_cita: 1 }] });
    assert.deepEqual(await svc.contadoresPaciente(1), { ok: true, contadores: { reservadas: 2 } });
    const todas = await svc.listarTodas();
    assert.equal(todas.total, 2);
    assert.deepEqual(await svc.listarMedicosDeEspecialidad(1), { ok: true, medicos: [{ id_medico: 3 }] });
});

// ================= reservarCita: validaciones =================
test('reservarCita rechaza cuando falta cualquier dato obligatorio (partición: cada campo vacío)', async () => {
    const { svc } = crearServicio();
    assert.equal((await svc.reservarCita(0, dataBase())).mensaje, 'Faltan datos obligatorios');
    for (const campo of ['fecha', 'hora', 'id_especialidad', 'id_medico']) {
        const d = dataBase();
        delete d[campo];
        const r = await svc.reservarCita(1, d);
        assert.equal(r.ok, false);
        assert.equal(r.mensaje, 'Faltan datos obligatorios');
    }
});

test('reservarCita: cuenta suspendida sin fecha de bloqueo impide reservar', async () => {
    const { svc } = crearServicio({ citaRepo: { obtenerEstadoUsuario: async () => ({ cuenta_bloqueada: true, inasistencias: 3, cancelaciones: 0, fecha_bloqueo: null }) } });
    const r = await svc.reservarCita(1, dataBase());
    assert.equal(r.ok, false);
    assert.equal(r.mensaje, 'Tu cuenta está suspendida. No puedes reservar citas.');
});

test('reservarCita: suspensión vigente por inasistencias informa días restantes', async () => {
    const hace2 = new Date(); hace2.setDate(hace2.getDate() - 2);
    const { svc } = crearServicio({
        citaRepo: {
            obtenerEstadoUsuario: async () => ({ cuenta_bloqueada: true, inasistencias: 3, cancelaciones: 0, fecha_bloqueo: fechaStr(hace2) }),
            obtenerConfig: async () => null,
        },
    });
    const r = await svc.reservarCita(1, dataBase());
    assert.equal(r.ok, false);
    assert.match(r.mensaje!, /por inasistencias\. Podrás reservar en 13 día\(s\)/);
});

test('reservarCita: suspensión por cancelaciones usa dias_suspension_cancelaciones', async () => {
    const hace1 = new Date(); hace1.setDate(hace1.getDate() - 1);
    const claves: string[] = [];
    const { svc } = crearServicio({
        citaRepo: {
            obtenerEstadoUsuario: async () => ({ cuenta_bloqueada: true, inasistencias: 0, cancelaciones: 3, fecha_bloqueo: fechaStr(hace1) }),
            obtenerConfig: async (k: string) => { claves.push(k); return k === 'dias_suspension_cancelaciones' ? '7' : '3'; },
        },
    });
    const r = await svc.reservarCita(1, dataBase());
    assert.match(r.mensaje!, /cancelaciones de último momento\. Podrás reservar en 6 día\(s\)/);
    assert.ok(claves.includes('dias_suspension_cancelaciones'));
});

test('reservarCita: suspensión cumplida (límite exacto) desbloquea la cuenta y continúa', async () => {
    const hace15 = new Date(); hace15.setDate(hace15.getDate() - 15);
    const { svc, llamadas } = crearServicio({
        citaRepo: { obtenerEstadoUsuario: async () => ({ cuenta_bloqueada: true, inasistencias: 3, cancelaciones: 0, fecha_bloqueo: fechaStr(hace15) }) },
    });
    const r = await svc.reservarCita(1, dataBase());
    assert.equal(r.ok, true);
    assert.deepEqual(llamadas.desbloquearCuenta, [[1]]);
});

test('reservarCita: fecha pasada o inválida no es reservable', async () => {
    const { svc } = crearServicio();
    assert.equal((await svc.reservarCita(1, { ...dataBase(), fecha: '2000-01-03' })).mensaje, 'No se puede reservar en fechas pasadas');
    assert.equal((await svc.reservarCita(1, { ...dataBase(), fecha: 'no-fecha' })).ok, false);
});

test('reservarCita: hoy con menos de 2 h de anticipación se rechaza', async () => {
    const ahora = new Date();
    if (ahora.getDay() === 0) return; // domingo: no laborable, otra regla aplica
    const { svc } = crearServicio();
    const r = await svc.reservarCita(1, { ...dataBase(), fecha: fechaStr(ahora), hora: '00:00:00' });
    assert.equal(r.mensaje, 'Debes reservar con al menos 2 horas de anticipación');
});

test('reservarCita: especialidad inexistente', async () => {
    const { svc } = crearServicio({ especialidadRepo: { findById: async () => null } });
    assert.equal((await svc.reservarCita(1, dataBase())).mensaje, 'La especialidad no existe');
});

test('reservarCita: especialidad pediátrica exige dependiente válido del tutor', async () => {
    const esp = { findById: async () => ({ id_especialidad: 1, requiere_datos_menor: true }) };
    const { svc } = crearServicio({ especialidadRepo: esp });
    assert.equal((await svc.reservarCita(1, dataBase())).mensaje, 'Esta especialidad requiere registrar los datos del menor');

    const { svc: svc2 } = crearServicio({ especialidadRepo: esp, familiarRepo: { perteneceATutor: async () => false } });
    assert.equal((await svc2.reservarCita(1, { ...dataBase(), id_dependiente: 8 })).mensaje, 'El familiar seleccionado no es válido');

    const { svc: svc3, llamadas } = crearServicio({ especialidadRepo: esp });
    const r = await svc3.reservarCita(1, { ...dataBase(), id_dependiente: 8 });
    assert.equal(r.ok, true);
    assert.equal(llamadas.save[0][0].id_dependiente, 8);
});

test('reservarCita: si la especialidad no requiere menor se descarta id_dependiente', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.reservarCita(1, { ...dataBase(), id_dependiente: 8 });
    assert.equal(r.ok, true);
    assert.equal(llamadas.save[0][0].id_dependiente, null);
});

test('reservarCita: médico que no pertenece a la especialidad', async () => {
    const { svc } = crearServicio({ horarioVirtualRepo: { listarMedicosDeEspecialidad: async () => [{ id_medico: 4 }] } });
    assert.match((await svc.reservarCita(1, dataBase())).mensaje!, /no pertenece a esa especialidad/);
});

test('reservarCita: validaciones del slot (fecha no habilitada, hora inválida, ocupada)', async () => {
    const { svc } = crearServicio({ horarioVirtualRepo: { obtenerSlots: async () => ({ ok: false, motivo: 'Fecha bloqueada' }) } });
    assert.equal((await svc.reservarCita(1, dataBase())).mensaje, 'Fecha bloqueada');

    const { svc: s2 } = crearServicio();
    assert.equal((await s2.reservarCita(1, { ...dataBase(), hora: '09:15:00' })).mensaje, 'La hora seleccionada no es un horario válido');
    assert.equal((await s2.reservarCita(1, { ...dataBase(), hora: '10:00:00' })).mensaje, 'Ese horario ya fue reservado, selecciona otro.');
});

test('reservarCita: el usuario ya tiene otra cita a la misma hora', async () => {
    const { svc } = crearServicio({ citaRepo: { usuarioYaTieneCitaEn: async () => true } });
    assert.equal((await svc.reservarCita(1, dataBase())).mensaje, 'Ya tienes una cita reservada a esa misma hora');
});

test('reservarCita: sin pago aprobado exige pago (con y sin mensaje)', async () => {
    const { svc } = crearServicio({ pagoService: { validarParaReserva: async () => ({ ok: false, mensaje: 'Debes pagar S/ 20' }) } });
    assert.deepEqual(await svc.reservarCita(1, dataBase()), { ok: false, mensaje: 'Debes pagar S/ 20', requiere_pago: true });
    const { svc: s2 } = crearServicio({ pagoService: { validarParaReserva: async () => ({ ok: false }) } });
    assert.equal((await s2.reservarCita(1, dataBase())).mensaje, 'Pago requerido');
});

test('reservarCita exitosa: toma horario, guarda cita y confirma el cobro en la misma transacción', async () => {
    const { svc, llamadas } = crearServicio();
    const r = await svc.reservarCita(1, dataBase());
    assert.equal(r.ok, true);
    assert.equal(r.mensaje, '¡Felicidades, ya tienes tu cita reservada!');
    assert.equal((r as any).cita.id_cita, 55);
    assert.equal((r as any).cita.id_horario, 99);
    assert.deepEqual(llamadas.tomarHorario[0], [TX, 3, FECHA_OK, HORA_OK]);
    assert.equal(llamadas.save[0][1], TX);
    assert.equal(llamadas.confirmarCobro[0][2], 55);
});

test('reservarCita: carrera detectada dentro de la transacción devuelve error de negocio', async () => {
    const { svc } = crearServicio({ citaRepo: { usuarioYaTieneCitaEn: async (...a: any[]) => a.length === 4 } });
    assert.deepEqual(await svc.reservarCita(1, dataBase()), { ok: false, mensaje: 'Ya tienes una cita reservada a esa misma hora' });
});

test('reservarCita: ErrorNegocio con extra se propaga en la respuesta', async () => {
    const { svc } = crearServicio({ pagoService: { confirmarCobro: async () => { throw new ErrorNegocio('Pago usado', 402, { requiere_pago: true }); } } });
    assert.deepEqual(await svc.reservarCita(1, dataBase()), { ok: false, mensaje: 'Pago usado', requiere_pago: true });
});

test('reservarCita: errores técnicos se relanzan', async () => {
    const { svc } = crearServicio({ horarioRepo: { tomarHorario: async () => { throw new Error('ER_LOCK'); } } });
    await assert.rejects(svc.reservarCita(1, dataBase()), /ER_LOCK/);
});

// ================= cancelarCita =================
const citaActiva = (over: any = {}) => ({ id_cita: 10, id_usuario: 1, estado: 'RESERVADA', fecha_registro: '2020-01-01T00:00:00', ...over });
const fechaHoraEn = (ms: number) => { const d = new Date(Date.now() + ms); return { fecha: fechaStr(d), hora: horaStr(d) }; };
const HORA = 3_600_000;

test('cancelarCita: cita inexistente, ajena o en estado no cancelable', async () => {
    const { svc } = crearServicio();
    assert.equal((await svc.cancelarCita(1, 10)).mensaje, 'La cita no existe');

    const { svc: s2 } = crearServicio({ citaRepo: { findById: async () => citaActiva({ id_usuario: 2 }) } });
    assert.equal((await s2.cancelarCita(1, 10)).mensaje, 'No puedes cancelar una cita que no es tuya');

    const { svc: s3 } = crearServicio({ citaRepo: { findById: async () => citaActiva({ estado: 'COMPLETADA' }) } });
    assert.equal((await s3.cancelarCita(1, 10)).mensaje, 'No se puede cancelar una cita en estado COMPLETADA');
});

test('cancelarCita: sin horario asociado o cita ya pasada', async () => {
    const { svc } = crearServicio({ citaRepo: { findById: async () => citaActiva() } });
    assert.equal((await svc.cancelarCita(1, 10)).mensaje, 'No se encontró el horario de la cita');

    const { svc: s2 } = crearServicio({ citaRepo: { findById: async () => citaActiva(), obtenerFechaHoraDeCita: async () => fechaHoraEn(-HORA) } });
    const r = await s2.cancelarCita(1, 10);
    assert.equal(r.ok, false);
    assert.match(r.mensaje!, /ya pasó/);
});

test('cancelarCita con 48 h de anticipación: sin sanción y sin saldo', async () => {
    const { svc, llamadas } = crearServicio({ citaRepo: { findById: async () => citaActiva(), obtenerFechaHoraDeCita: async () => fechaHoraEn(48 * HORA) } });
    const r = await svc.cancelarCita(1, 10);
    assert.deepEqual(r, { ok: true, mensaje: 'Cita cancelada correctamente', id_cita: 10, sancionada: false, cuentaBloqueada: false, saldo_a_favor: null });
    assert.equal(llamadas.crearNotificacion, undefined);
});

test('cancelarCita con menos de 24 h: sanciona y avisa que queda 1 cancelación', async () => {
    const { svc, llamadas } = crearServicio({
        citaRepo: {
            findById: async () => citaActiva(), obtenerFechaHoraDeCita: async () => fechaHoraEn(5 * HORA),
            incrementarCancelaciones: async () => 2, obtenerConfig: async () => '3',
        },
    });
    const r = await svc.cancelarCita(1, 10);
    assert.equal(r.sancionada, true);
    assert.equal(r.cuentaBloqueada, false);
    assert.match(r.mensaje!, /cancelación tardía/);
    assert.match(llamadas.crearNotificacion[0][1], /queda 1 cancelación/);
    assert.equal(llamadas.crearNotificacion[0][4], 'SANCION');
});

test('cancelarCita tardía con límite por defecto (3) y varias restantes', async () => {
    const { svc, llamadas } = crearServicio({
        citaRepo: { findById: async () => citaActiva(), obtenerFechaHoraDeCita: async () => fechaHoraEn(5 * HORA), incrementarCancelaciones: async () => 1 },
    });
    await svc.cancelarCita(1, 10);
    assert.match(llamadas.crearNotificacion[0][1], /\(1 de 3\).*quedan 2 cancelaciones/);
});

test('cancelarCita tardía que alcanza el límite bloquea la cuenta; pago queda como saldo a favor', async () => {
    const { svc, llamadas } = crearServicio({
        citaRepo: { findById: async () => citaActiva(), obtenerFechaHoraDeCita: async () => fechaHoraEn(5 * HORA), incrementarCancelaciones: async () => 3 },
        pagoService: { montoPagadoDeCita: async () => 20 },
    });
    const r = await svc.cancelarCita(1, 10);
    assert.equal(r.cuentaBloqueada, true);
    assert.match(r.mensaje!, /tu cuenta ha sido suspendida\. Tu pago de S\/ 20\.00 queda como saldo a favor/);
    assert.deepEqual(llamadas.bloquear, [[1]]);
    assert.equal(llamadas.crearNotificacion[0][4], 'BLOQUEO_CUENTA');
    assert.equal(r.saldo_a_favor, 20);
});

test('cancelarCita en periodo de gracia (reservada hace minutos) no sanciona', async () => {
    const { svc } = crearServicio({
        citaRepo: { findById: async () => citaActiva({ fecha_registro: new Date(Date.now() - 5 * 60_000).toISOString() }), obtenerFechaHoraDeCita: async () => fechaHoraEn(5 * HORA) },
    });
    assert.equal((await svc.cancelarCita(1, 10)).sancionada, false);
});

test('cancelarCita: si la cita ya no está activa al cancelar devuelve error; errores técnicos se relanzan', async () => {
    const { svc } = crearServicio({ citaRepo: { findById: async () => citaActiva(), obtenerFechaHoraDeCita: async () => fechaHoraEn(48 * HORA), cancelar: async () => false } });
    assert.deepEqual(await svc.cancelarCita(1, 10), { ok: false, mensaje: 'La cita ya no está activa' });

    const { svc: s2 } = crearServicio({ citaRepo: { findById: async () => citaActiva(), obtenerFechaHoraDeCita: async () => fechaHoraEn(48 * HORA), cancelar: async () => { throw new Error('BD caída'); } } });
    await assert.rejects(s2.cancelarCita(1, 10), /BD caída/);
});
