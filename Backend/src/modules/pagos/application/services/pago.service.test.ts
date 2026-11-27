/// <reference types="node" />
// Pruebas unitarias de PagoService (sin BD ni red: AppDataSource.query,
// SeguroService y fetch se reemplazan por dobles de prueba).
import test from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';
import { PagoService } from './pago.service';
import { ErrorNegocio } from '../../../../shared/db/transaccion';

// ---------------------------------------------------------------
// Utilidades de aislamiento
// ---------------------------------------------------------------
const ENV_KEYS = ['PAGOS_HABILITADOS', 'TARIFA_CONSULTA_PEN', 'FRONTEND_URL', 'MP_ACCESS_TOKEN', 'NODE_ENV', 'BACKEND_PUBLIC_URL'];

type Llamada = { sql: string; params: any[] };

interface OpcionesBD {
    dni?: string | null;          // DNI del titular
    dniDep?: string | null;       // DNI del familiar
    aprobados?: any[];            // filas para saldoDisponible
    saldos?: any[];               // filas para saldosDelPaciente
    montoCita?: any[];            // filas para montoPagadoDeCita
    pagoPorId?: any | null;       // fila para verificar / validarParaReserva
    montoPago?: number | null;    // monto registrado (actualizarDesdeMP)
    insertId?: number;
}

async function escenario(
    opts: { env?: Record<string, string | undefined>; bd?: OpcionesBD; seguro?: any; fetch?: (url: string, init?: any) => any },
    fn: (svc: PagoService, llamadas: Llamada[], urls: { url: string; init?: any }[]) => Promise<void>,
) {
    const envOriginal: Record<string, string | undefined> = {};
    for (const k of ENV_KEYS) { envOriginal[k] = process.env[k]; delete process.env[k]; }
    process.env.NODE_ENV = 'test';
    for (const [k, v] of Object.entries(opts.env ?? {})) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }

    const bd: OpcionesBD = { dni: '12345678', dniDep: '87654321', aprobados: [], saldos: [], montoCita: [], pagoPorId: null, montoPago: 20, insertId: 55, ...(opts.bd ?? {}) };
    const llamadas: Llamada[] = [];
    const queryOriginal = AppDataSource.query;
    (AppDataSource as any).query = async (sql: string, params: any[] = []) => {
        llamadas.push({ sql, params });
        if (sql.includes('id_tutor = ?')) return bd.dniDep ? [{ dni: bd.dniDep }] : [];
        if (sql.includes('SELECT dni FROM usuarios')) return bd.dni ? [{ dni: bd.dni }] : [];
        if (sql.includes('LEFT JOIN usuarios u')) return bd.saldos;
        if (sql.includes('p.dni_paciente = ?')) return bd.aprobados;
        if (sql.includes('WHERE id_cita = ?')) return bd.montoCita;
        if (sql.includes('p.id_pago = ? AND p.id_usuario = ?')) return bd.pagoPorId ? [bd.pagoPorId] : [];
        if (sql.includes('INSERT INTO pagos')) return { insertId: bd.insertId };
        if (sql.includes('SELECT monto FROM pagos WHERE id_pago')) return bd.montoPago == null ? [] : [{ monto: bd.montoPago }];
        if (sql.includes('UPDATE')) return { affectedRows: 1 };
        throw new Error('SQL no esperado en la prueba: ' + sql);
    };

    const urls: { url: string; init?: any }[] = [];
    const fetchOriginal = globalThis.fetch;
    (globalThis as any).fetch = async (url: string, init?: any) => {
        urls.push({ url, init });
        if (!opts.fetch) throw new Error('fetch no esperado');
        return opts.fetch(url, init);
    };

    const errorOriginal = console.error;
    console.error = () => { /* silencio en pruebas */ };
    try {
        const svc = new PagoService();
        (svc as any).seguroService = { consultar: async () => opts.seguro ?? SIN_VERIFICAR };
        await fn(svc, llamadas, urls);
    } finally {
        (AppDataSource as any).query = queryOriginal;
        globalThis.fetch = fetchOriginal;
        console.error = errorOriginal;
        for (const k of ENV_KEYS) {
            if (envOriginal[k] === undefined) delete process.env[k]; else process.env[k] = envOriginal[k];
        }
    }
}

function respuesta(ok: boolean, body: any, status = ok ? 200 : 400) {
    return { ok, status, json: async () => body };
}

const base = { dni: '12345678', tipo: 'SIS', fuente: 'SIS_SCRAPER', consultado_en: null, vence_en: null, puede_recalibrar: true, recalibrar_desde: null };
const CON_SIS = { ...base, estado: 'CON_SIS', tiene_seguro: true, verificado: true };
const SIN_SIS = { ...base, estado: 'SIN_SIS', tipo: 'NINGUNO', tiene_seguro: false, verificado: true };
const SIN_VERIFICAR = { ...base, estado: 'SIN_VERIFICAR', tipo: 'DESCONOCIDO', tiene_seguro: false, verificado: false };

const pagoAprobado = (extra: any = {}) => ({
    id_pago: 9, estado: 'APROBADO', dni_paciente: '12345678', id_cita: null, estado_cita: null,
    monto: '20.00', creado_en: '2026-11-01T10:00:00Z', ...extra,
});

// ---------------------------------------------------------------
// evaluar / saldo
// ---------------------------------------------------------------
test('evaluar: sin DNI registrado del titular lanza error 400', async () => {
    await escenario({ bd: { dni: null } }, async (svc) => {
        await assert.rejects(svc.evaluar(1), (e: any) => e.status === 400 && /DNI/.test(e.message));
    });
});

test('evaluar: familiar inexistente (no pertenece al tutor) lanza error 400', async () => {
    await escenario({ bd: { dniDep: null } }, async (svc) => {
        await assert.rejects(svc.evaluar(1, 33), (e: any) => e.status === 400);
    });
});

test('evaluar: paciente con SIS activo y verificado no requiere pago', async () => {
    await escenario({ seguro: CON_SIS }, async (svc) => {
        const ev = await svc.evaluar(1);
        assert.equal(ev.dni, '12345678');
        assert.equal(ev.requiere_pago, false);
        assert.equal(ev.usa_saldo, false);
        assert.equal(ev.monto, 20);
        assert.equal(ev.moneda, 'PEN');
    });
});

test('evaluar: familiar sin SIS y sin saldo requiere pago con la tarifa configurada', async () => {
    await escenario({ env: { TARIFA_CONSULTA_PEN: '35' }, seguro: SIN_SIS }, async (svc, llamadas) => {
        const ev = await svc.evaluar(1, 33);
        assert.equal(ev.dni, '87654321');
        assert.equal(ev.requiere_pago, true);
        assert.equal(ev.saldo, null);
        assert.equal(ev.monto, 35);
        assert.deepEqual(llamadas[0].params, [33, 1]);
    });
});

test('evaluar: con saldo a favor usa el saldo y no pide pago nuevo', async () => {
    await escenario({ bd: { aprobados: [pagoAprobado()] } }, async (svc) => {
        const ev = await svc.evaluar(1);
        assert.equal(ev.usa_saldo, true);
        assert.equal(ev.requiere_pago, false);
        assert.deepEqual(ev.saldo, { id_pago: 9, monto: 20, creado_en: '2026-11-01T10:00:00.000Z' });
    });
});

test('evaluar: con PAGOS_HABILITADOS=false nunca se cobra', async () => {
    await escenario({ env: { PAGOS_HABILITADOS: 'false' } }, async (svc) => {
        const ev = await svc.evaluar(1);
        assert.equal(ev.requiere_pago, false);
        assert.equal(ev.usa_saldo, false);
    });
});

test('saldoDisponible: omite pagos usados o insuficientes y toma el primero usable', async () => {
    const filas = [
        pagoAprobado({ id_pago: 1, id_cita: 4, estado_cita: 'COMPLETADA' }),
        pagoAprobado({ id_pago: 2, monto: '10.00' }),
        pagoAprobado({ id_pago: 3, id_cita: 7, estado_cita: 'CANCELADA' }),
    ];
    await escenario({ bd: { aprobados: filas } }, async (svc) => {
        const s = await svc.saldoDisponible(1, '12345678');
        assert.equal(s?.id_pago, 3);
    });
    await escenario({ bd: { aprobados: [pagoAprobado({ dni_paciente: '00000000' })] } }, async (svc) => {
        assert.equal(await svc.saldoDisponible(1, '12345678'), null);
    });
});

test('saldosDelPaciente: lista solo saldos usables con el nombre del paciente', async () => {
    const saldos = [
        { ...pagoAprobado({ id_pago: 1 }), nombres: 'Ana', apellidos: 'Pérez' },
        { ...pagoAprobado({ id_pago: 2, dni_paciente: '87654321' }), nombres: null, apellidos: null },
        { ...pagoAprobado({ id_pago: 3, id_cita: 5, estado_cita: 'PENDIENTE' }), nombres: 'X', apellidos: 'Y' },
        { ...pagoAprobado({ id_pago: 4, dni_paciente: null }), nombres: 'Z', apellidos: 'Z' },
    ];
    await escenario({ bd: { saldos } }, async (svc) => {
        const r = await svc.saldosDelPaciente(1);
        assert.equal(r.length, 3);
        assert.deepEqual(r[0], { id_pago: 1, monto: 20, dni: '12345678', paciente: 'Ana Pérez', creado_en: '2026-11-01T10:00:00.000Z' });
        assert.equal(r[1].paciente, '');
        assert.equal(r[1].dni, '87654321');
    });
});

test('montoPagadoDeCita: devuelve el monto aprobado o null si no hubo pago', async () => {
    await escenario({ bd: { montoCita: [{ monto: '20.50' }] } }, async (svc) => {
        assert.equal(await svc.montoPagadoDeCita(3), 20.5);
    });
    await escenario({ bd: { montoCita: [] } }, async (svc) => {
        assert.equal(await svc.montoPagadoDeCita(3), null);
    });
});

// ---------------------------------------------------------------
// crearCheckout
// ---------------------------------------------------------------
test('crearCheckout: cita cubierta por SIS no requiere pago', async () => {
    await escenario({ seguro: CON_SIS }, async (svc, llamadas) => {
        const r: any = await svc.crearCheckout(1, {});
        assert.equal(r.ok, true);
        assert.equal(r.requiere_pago, false);
        assert.equal(r.mensaje, 'Esta cita no requiere pago');
        assert.ok(!llamadas.some(l => l.sql.includes('INSERT')));
    });
});

test('crearCheckout: con saldo a favor informa que se usará el pago anterior', async () => {
    await escenario({ bd: { aprobados: [pagoAprobado()] } }, async (svc) => {
        const r: any = await svc.crearCheckout(1, {});
        assert.equal(r.requiere_pago, false);
        assert.match(r.mensaje, /saldo a favor/);
    });
});

test('crearCheckout: sin token en desarrollo crea un pago SIMULADO', async () => {
    await escenario({ env: { FRONTEND_URL: 'http://localhost:4200/' } }, async (svc, llamadas, urls) => {
        const r: any = await svc.crearCheckout(1, { descripcion: 'x'.repeat(300) });
        assert.equal(r.simulado, true);
        assert.equal(r.id_pago, 55);
        assert.equal(r.init_point, 'http://localhost:4200/paciente/reservar?pago=ok&id_pago=55');
        const ins = llamadas.find(l => l.sql.includes('INSERT'))!;
        assert.equal(ins.params[3].length, 200);
        assert.ok(llamadas.some(l => l.sql.includes("mp_preference_id = 'SIMULADO'")));
        assert.equal(urls.length, 0);
    });
});

test('crearCheckout: en producción sin token responde pasarela no configurada', async () => {
    await escenario({ env: { NODE_ENV: 'production' } }, async (svc) => {
        const r: any = await svc.crearCheckout(1, {});
        assert.equal(r.ok, false);
        assert.match(r.mensaje, /MP_ACCESS_TOKEN/);
    });
});

test('crearCheckout: con Mercado Pago en sandbox devuelve sandbox_init_point y arma back_urls', async () => {
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-123', FRONTEND_URL: 'https://carenest.pe', BACKEND_PUBLIC_URL: 'https://api.carenest.pe/' },
        fetch: () => respuesta(true, { id: 'pref-1', init_point: 'https://mp/real', sandbox_init_point: 'https://mp/sandbox' }),
    }, async (svc, llamadas, urls) => {
        const r: any = await svc.crearCheckout(1, { descripcion: 'Consulta pediatría' });
        assert.equal(r.ok, true);
        assert.equal(r.simulado, false);
        assert.equal(r.init_point, 'https://mp/sandbox');
        const body = JSON.parse(urls[0].init.body);
        assert.equal(urls[0].url, 'https://api.mercadopago.com/checkout/preferences');
        assert.equal(urls[0].init.headers.Authorization, 'Bearer TEST-123');
        assert.equal(body.auto_return, 'approved');
        assert.equal(body.notification_url, 'https://api.carenest.pe/pagos/webhook');
        assert.equal(body.items[0].title, 'Consulta pediatría');
        assert.equal(body.back_urls.failure, 'https://carenest.pe/paciente/reservar?pago=error&id_pago=55');
        assert.ok(llamadas.some(l => l.sql.includes('mp_preference_id = ?') && l.params[0] === 'pref-1'));
    });
});

test('crearCheckout: en producción con token real devuelve init_point y omite auto_return en http', async () => {
    await escenario({
        env: { MP_ACCESS_TOKEN: 'APP_USR-1', NODE_ENV: 'production' },
        fetch: () => respuesta(true, { id: 'p', init_point: 'https://mp/real', sandbox_init_point: 'https://mp/sandbox' }),
    }, async (svc, _l, urls) => {
        const r: any = await svc.crearCheckout(1, {});
        assert.equal(r.init_point, 'https://mp/real');
        const body = JSON.parse(urls[0].init.body);
        assert.equal(body.auto_return, undefined);
        assert.equal(body.notification_url, undefined);
        assert.equal(body.items[0].title, 'Consulta médica');
    });
});

test('crearCheckout: si Mercado Pago falla marca el pago RECHAZADO', async () => {
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-1' },
        fetch: () => ({ ok: false, status: 500, json: async () => { throw new Error('no json'); } }),
    }, async (svc, llamadas) => {
        const r: any = await svc.crearCheckout(1, {});
        assert.equal(r.ok, false);
        assert.match(r.mensaje, /Mercado Pago/);
        assert.ok(llamadas.some(l => l.sql.includes("estado = 'RECHAZADO'")));
    });
    // respuesta OK pero sin init_point también se considera fallo
    await escenario({ env: { MP_ACCESS_TOKEN: 'TEST-1' }, fetch: () => respuesta(true, { id: 'x' }) }, async (svc) => {
        const r: any = await svc.crearCheckout(1, {});
        assert.equal(r.ok, false);
    });
});

// ---------------------------------------------------------------
// verificar / webhook
// ---------------------------------------------------------------
test('verificar: pago inexistente o de otro usuario', async () => {
    await escenario({}, async (svc) => {
        assert.deepEqual(await svc.verificar(1, 99), { ok: false, mensaje: 'Pago no encontrado' });
    });
});

test('verificar: pago APROBADO indica si ya está usado en una cita vigente', async () => {
    await escenario({ bd: { pagoPorId: pagoAprobado({ id_cita: 3, estado_cita: 'PENDIENTE' }) } }, async (svc) => {
        assert.deepEqual(await svc.verificar(1, 9), { ok: true, estado: 'APROBADO', usado: true });
    });
    await escenario({ bd: { pagoPorId: pagoAprobado({ id_cita: 3, estado_cita: 'CANCELADA' }) } }, async (svc) => {
        assert.equal((await svc.verificar(1, 9) as any).usado, false);
    });
    await escenario({ bd: { pagoPorId: pagoAprobado({ estado: 'EXONERADO' }) } }, async (svc) => {
        assert.deepEqual(await svc.verificar(1, 9), { ok: true, estado: 'EXONERADO', usado: false });
    });
});

test('verificar: en modo simulado aprueba el pago SIMULADO', async () => {
    await escenario({ bd: { pagoPorId: { estado: 'PENDIENTE', mp_preference_id: 'SIMULADO' } } }, async (svc, llamadas) => {
        const r: any = await svc.verificar(1, 9);
        assert.deepEqual(r, { ok: true, estado: 'APROBADO', usado: false, simulado: true });
        assert.ok(llamadas.some(l => l.sql.includes("mp_payment_id = 'SIMULADO'")));
    });
});

test('verificar: sin token en producción queda PENDIENTE sin consultar a Mercado Pago', async () => {
    await escenario({ env: { NODE_ENV: 'production' }, bd: { pagoPorId: { estado: 'PENDIENTE', mp_preference_id: 'SIMULADO' } } }, async (svc, _l, urls) => {
        assert.deepEqual(await svc.verificar(1, 9), { ok: true, estado: 'PENDIENTE', usado: false });
        assert.equal(urls.length, 0);
    });
});

test('verificar: con paymentId aprobado y monto suficiente actualiza a APROBADO', async () => {
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-1' },
        bd: { pagoPorId: { estado: 'PENDIENTE', mp_preference_id: 'pref' }, montoPago: 20 },
        fetch: () => respuesta(true, { id: 777, status: 'approved', external_reference: '9', transaction_amount: 20 }),
    }, async (svc, llamadas, urls) => {
        const r: any = await svc.verificar(1, 9, 'pay/1');
        assert.equal(r.estado, 'APROBADO');
        assert.equal(urls[0].url, 'https://api.mercadopago.com/v1/payments/pay%2F1');
        const upd = llamadas.find(l => l.sql.includes('mp_payment_id = ?'))!;
        assert.deepEqual(upd.params, ['APROBADO', '777', 9]);
    });
});

test('verificar: pago aprobado con monto menor a la tarifa queda PENDIENTE (valor límite)', async () => {
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-1' },
        bd: { pagoPorId: { estado: 'PENDIENTE' }, montoPago: 20 },
        fetch: () => respuesta(true, { id: 1, status: 'approved', external_reference: '9', transaction_amount: 19.99 }),
    }, async (svc, llamadas) => {
        assert.equal((await svc.verificar(1, 9, 'p') as any).estado, 'PENDIENTE');
        assert.ok(!llamadas.some(l => l.sql.includes('mp_payment_id = ?')));
    });
});

test('verificar: paymentId de otra operación se ignora (PENDIENTE)', async () => {
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-1' },
        bd: { pagoPorId: { estado: 'PENDIENTE' } },
        fetch: () => respuesta(true, { id: 1, status: 'approved', external_reference: '100' }),
    }, async (svc) => {
        assert.equal((await svc.verificar(1, 9, 'p') as any).estado, 'PENDIENTE');
    });
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-1' },
        bd: { pagoPorId: { estado: 'PENDIENTE' } },
        fetch: () => respuesta(false, {}),
    }, async (svc) => {
        assert.equal((await svc.verificar(1, 9, 'p') as any).estado, 'PENDIENTE');
    });
});

test('verificar: sin paymentId busca por referencia externa y mapea rechazado', async () => {
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-1' },
        bd: { pagoPorId: { estado: 'PENDIENTE' } },
        fetch: () => respuesta(true, { results: [{ id: 5, status: 'rejected' }] }),
    }, async (svc, _l, urls) => {
        assert.equal((await svc.verificar(1, 9) as any).estado, 'RECHAZADO');
        assert.match(urls[0].url, /payments\/search\?external_reference=9/);
    });
    await escenario({
        env: { MP_ACCESS_TOKEN: 'TEST-1' },
        bd: { pagoPorId: { estado: 'PENDIENTE' } },
        fetch: () => respuesta(true, { results: [{ id: 5, status: 'in_process' }] }),
    }, async (svc) => {
        assert.equal((await svc.verificar(1, 9) as any).estado, 'PENDIENTE');
    });
    for (const body of [{}, { results: [] }]) {
        await escenario({ env: { MP_ACCESS_TOKEN: 'TEST-1' }, bd: { pagoPorId: { estado: 'PENDIENTE' } }, fetch: () => respuesta(true, body) }, async (svc) => {
            assert.equal((await svc.verificar(1, 9) as any).estado, 'PENDIENTE');
        });
    }
    await escenario({ env: { MP_ACCESS_TOKEN: 'TEST-1' }, bd: { pagoPorId: { estado: 'PENDIENTE' } }, fetch: () => respuesta(false, {}) }, async (svc) => {
        assert.equal((await svc.verificar(1, 9) as any).estado, 'PENDIENTE');
    });
});

test('procesarWebhook: ignora avisos sin paymentId o sin token', async () => {
    await escenario({ env: { MP_ACCESS_TOKEN: 'TEST-1' } }, async (svc, llamadas, urls) => {
        await svc.procesarWebhook(undefined);
        assert.equal(urls.length, 0);
        assert.equal(llamadas.length, 0);
    });
    await escenario({}, async (svc, _l, urls) => {
        await svc.procesarWebhook('123');
        assert.equal(urls.length, 0);
    });
});

test('procesarWebhook: pago no encontrado en MP o sin referencia válida no actualiza nada', async () => {
    await escenario({ env: { MP_ACCESS_TOKEN: 'TEST-1' }, fetch: () => respuesta(false, {}) }, async (svc, llamadas) => {
        await svc.procesarWebhook('123');
        assert.equal(llamadas.length, 0);
    });
    await escenario({ env: { MP_ACCESS_TOKEN: 'TEST-1' }, fetch: () => respuesta(true, { id: 1, status: 'approved', external_reference: 'abc' }) }, async (svc, llamadas) => {
        await svc.procesarWebhook('123');
        assert.equal(llamadas.length, 0);
    });
});

test('procesarWebhook: re-consulta a MP y actualiza el pago (reembolso → RECHAZADO)', async () => {
    await escenario({ env: { MP_ACCESS_TOKEN: 'TEST-1' }, fetch: () => respuesta(true, { id: 8, status: 'refunded', external_reference: '9' }) }, async (svc, llamadas) => {
        await svc.procesarWebhook('8');
        const upd = llamadas.find(l => l.sql.includes('mp_payment_id = ?'))!;
        assert.deepEqual(upd.params, ['RECHAZADO', '8', 9]);
    });
});

// ---------------------------------------------------------------
// validarParaReserva / confirmarCobro
// ---------------------------------------------------------------
test('validarParaReserva: con pagos deshabilitados siempre permite reservar', async () => {
    await escenario({ env: { PAGOS_HABILITADOS: 'false' } }, async (svc, llamadas) => {
        assert.deepEqual(await svc.validarParaReserva(1, undefined, undefined), { ok: true, requiere_pago: false });
        assert.equal(llamadas.length, 0);
    });
});

test('validarParaReserva: paciente cubierto por SIS queda exonerado', async () => {
    await escenario({ seguro: CON_SIS }, async (svc) => {
        assert.deepEqual(await svc.validarParaReserva(1, undefined, 9), { ok: true, requiere_pago: false, exonerado: true, dni: '12345678' });
    });
});

test('validarParaReserva: pago indicado inexistente o no usable se rechaza', async () => {
    await escenario({}, async (svc) => {
        const r = await svc.validarParaReserva(1, undefined, 9);
        assert.deepEqual(r, { ok: false, requiere_pago: true, mensaje: 'Pago no encontrado.' });
    });
    await escenario({ bd: { pagoPorId: pagoAprobado({ estado: 'PENDIENTE' }) } }, async (svc) => {
        const r = await svc.validarParaReserva(1, undefined, 9);
        assert.equal(r.ok, false);
        assert.match(r.mensaje!, /no está aprobado/);
    });
    await escenario({ bd: { pagoPorId: pagoAprobado({ dni_paciente: '11111111' }) } }, async (svc) => {
        assert.match((await svc.validarParaReserva(1, undefined, 9)).mensaje!, /otro paciente/);
    });
});

test('validarParaReserva: pago indicado válido para este paciente se acepta', async () => {
    await escenario({ bd: { pagoPorId: pagoAprobado() } }, async (svc) => {
        assert.deepEqual(await svc.validarParaReserva(1, undefined, 9), { ok: true, requiere_pago: true, id_pago: 9, dni: '12345678' });
    });
});

test('validarParaReserva: sin pago indicado usa el saldo a favor', async () => {
    await escenario({ bd: { aprobados: [pagoAprobado({ id_pago: 4 })] } }, async (svc) => {
        assert.deepEqual(await svc.validarParaReserva(1, undefined, undefined), { ok: true, requiere_pago: true, id_pago: 4, dni: '12345678' });
    });
});

test('validarParaReserva: sin SIS ni pago explica el motivo según la verificación', async () => {
    await escenario({ seguro: SIN_SIS }, async (svc) => {
        const r = await svc.validarParaReserva(1, undefined, undefined);
        assert.equal(r.ok, false);
        assert.equal(r.mensaje, 'El paciente no cuenta con SIS activo. Verifica el SIS o paga S/ 20.00 para confirmar la cita.');
    });
    await escenario({ seguro: SIN_VERIFICAR }, async (svc) => {
        const r = await svc.validarParaReserva(1, undefined, undefined);
        assert.match(r.mensaje!, /^No hay una verificación vigente del SIS/);
    });
});

function txFalso(resultado: any) {
    const llamadas: Llamada[] = [];
    return { llamadas, tx: { query: async (sql: string, params: any[]) => { llamadas.push({ sql, params }); return resultado; } } as any };
}

test('confirmarCobro: vincula el pago con la cita cuando sigue disponible', async () => {
    const svc = new PagoService();
    const { tx, llamadas } = txFalso({ affectedRows: 1 });
    await svc.confirmarCobro({ ok: true, id_pago: 9, dni: '12345678' }, 1, 30, tx);
    assert.deepEqual(llamadas[0].params, [30, 9, 1, '12345678']);
});

test('confirmarCobro: si el pago ya fue usado lanza ErrorNegocio 402 (rollback)', async () => {
    const svc = new PagoService();
    for (const res of [{ affectedRows: 0 }, undefined]) {
        const { tx, llamadas } = txFalso(res);
        await assert.rejects(
            svc.confirmarCobro({ ok: true, id_pago: 9 }, 1, 30, tx),
            (e: any) => e instanceof ErrorNegocio && e.status === 402 && (e.extra as any).requiere_pago === true,
        );
        assert.equal(llamadas[0].params[3], '');
    }
});

test('confirmarCobro: cita exonerada registra un pago EXONERADO; sin cobro no hace nada', async () => {
    const svc = new PagoService();
    const a = txFalso({});
    await svc.confirmarCobro({ ok: true, exonerado: true, dni: '12345678' }, 1, 30, a.tx);
    assert.match(a.llamadas[0].sql, /'EXONERADO'/);
    assert.deepEqual(a.llamadas[0].params, [1, 30, '12345678']);

    const b = txFalso({});
    await svc.confirmarCobro({ ok: true, exonerado: true }, 1, 30, b.tx);
    assert.deepEqual(b.llamadas[0].params, [1, 30, null]);

    const c = txFalso({});
    await svc.confirmarCobro({ ok: true, requiere_pago: false }, 1, 30, c.tx);
    assert.equal(c.llamadas.length, 0);
});
