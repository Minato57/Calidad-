/// <reference types="node" />
// Pruebas unitarias de SeguroService (sin BD ni red: AppDataSource.query
// y el cliente del portal del SIS se reemplazan por dobles de prueba).
import test from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';
import { SeguroService } from './seguro.service';
import { SisPortalError } from '../../infrastructure/sis-portal.client';

// ---------------------------------------------------------------
// Utilidades de aislamiento
// ---------------------------------------------------------------
const ENV_KEYS = ['SIS_VIGENCIA_DIAS', 'SEGURO_PROVIDER', 'NODE_ENV', 'SIS_SIMULADO_ASEGURADOS'];
const SEP = '\u00AC';
const DIA = 86_400_000;
const DNI = '12345678';

type Llamada = { sql: string; params: any[] };

interface BD {
    filas?: Record<string, any>;     // seguros_consultas por DNI
    persona?: any | null;            // usuarios WHERE dni = ?
    personas?: any[];                // titular + familiares
    gestionables?: any[];            // puedeGestionarDni
    avisos?: any[];                  // avisarVencimientos
}

async function escenario(
    opts: { env?: Record<string, string>; bd?: BD; portal?: any },
    fn: (svc: SeguroService, llamadas: Llamada[], bd: BD) => Promise<void>,
) {
    const envOriginal: Record<string, string | undefined> = {};
    for (const k of ENV_KEYS) { envOriginal[k] = process.env[k]; delete process.env[k]; }
    process.env.NODE_ENV = 'test';
    Object.assign(process.env, opts.env ?? {});

    const bd: BD = {
        filas: {},
        persona: { nombres: 'Juan', apellidos: 'Pérez García', fecha_nacimiento: '1990-05-10' },
        personas: [], gestionables: [], avisos: [],
        ...(opts.bd ?? {}),
    };
    const llamadas: Llamada[] = [];
    const queryOriginal = AppDataSource.query;
    (AppDataSource as any).query = async (sql: string, params: any[] = []) => {
        llamadas.push({ sql, params });
        if (sql.includes('FROM seguros_consultas WHERE dni IN')) {
            return params.map(d => bd.filas![d]).filter(Boolean);
        }
        if (sql.includes('INSERT INTO seguros_consultas')) {
            const [dni, , asegurado, fuente, detalle] = params;
            bd.filas![dni] = { dni, asegurado, fuente, detalle, verificado: 1, consultado_en: new Date() };
            return { affectedRows: 1 };
        }
        if (sql.includes('SELECT nombres, apellidos, fecha_nacimiento')) return bd.persona ? [bd.persona] : [];
        if (sql.includes('SELECT id_usuario FROM usuarios WHERE dni')) return bd.gestionables;
        if (sql.includes('AS es_titular')) return bd.personas;
        if (sql.includes('INNER JOIN usuarios u ON u.dni = s.dni')) return bd.avisos;
        if (sql.includes('INSERT INTO notificaciones') || sql.includes('UPDATE seguros_consultas')) return { affectedRows: 1 };
        throw new Error('SQL no esperado en la prueba: ' + sql);
    };
    const errorOriginal = console.error;
    const warnOriginal = console.warn;
    console.error = () => { /* silencio */ };
    console.warn = () => { /* silencio */ };
    try {
        const svc = new SeguroService();
        (svc as any).portal = opts.portal ?? {
            iniciarSesion: async () => { throw new Error('portal no esperado'); },
            consultar: async () => { throw new Error('portal no esperado'); },
        };
        await fn(svc, llamadas, bd);
    } finally {
        (AppDataSource as any).query = queryOriginal;
        console.error = errorOriginal;
        console.warn = warnOriginal;
        for (const k of ENV_KEYS) {
            if (envOriginal[k] === undefined) delete process.env[k]; else process.env[k] = envOriginal[k];
        }
    }
}

const hace = (ms: number) => new Date(Date.now() - ms);
const fila = (extra: any = {}) => ({ dni: DNI, asegurado: 1, verificado: 1, fuente: 'SIS_SCRAPER', detalle: 'Afiliación ACTIVO', consultado_en: hace(10 * DIA), ...extra });

/** Arma una respuesta descifrada del portal: cabeceras $ restricciones $ estructura $ filas. */
function respuestaSIS(cabeceras: string[], filas: string[][]): string {
    return cabeceras.map(c => `${c}${SEP}x`).join('|') + '$r$e$' + filas.map(f => f.join(SEP)).join('|');
}
const CAB = ['Apellidos y Nombres', 'Estado', 'Tipo de Asegurado'];

function portalQueResponde(descifrada: string, registro: any[] = []) {
    return {
        iniciarSesion: async () => ({ token: 'tok', captchaPng: Buffer.from('png') }),
        consultar: async (token: string, trama: string) => { registro.push({ token, trama }); return descifrada; },
    };
}

const datosOk = (extra: any = {}) => ({ dni: DNI, fechaNacimiento: '1990-05-10', codigoCaptcha: ' AB12 ', token: 'token-valido-123', ...extra });

let siguienteUsuario = 1000;
const nuevoUsuario = () => ++siguienteUsuario;

// ---------------------------------------------------------------
// consultar / estado (vigencia de 90 días)
// ---------------------------------------------------------------
test('consultar: DNI con formato inválido lanza 400 (7, 9 dígitos o letras)', async () => {
    await escenario({}, async (svc) => {
        for (const dni of ['1234567', '123456789', '1234567a', '']) {
            await assert.rejects(svc.consultar(dni), (e: any) => e.status === 400);
        }
    });
});

test('consultar: DNI nunca verificado queda SIN_VERIFICAR', async () => {
    await escenario({}, async (svc) => {
        const r = await svc.consultar(DNI);
        assert.equal(r.estado, 'SIN_VERIFICAR');
        assert.equal(r.tipo, 'DESCONOCIDO');
        assert.equal(r.verificado, false);
        assert.equal(r.fuente, 'SIS_SCRAPER');
        assert.equal(r.detalle, 'Aún no se verifica en el portal del SIS');
        assert.equal(r.consultado_en, null);
        assert.equal(r.puede_recalibrar, true);
    });
});

test('consultar: en modo demo un DNI sin fila figura con fuente SIMULADO', async () => {
    await escenario({ env: { SEGURO_PROVIDER: 'Simulado' } }, async (svc) => {
        assert.equal((await svc.consultar(DNI)).fuente, 'SIMULADO');
    });
});

test('consultar: SIS activo dentro de la vigencia → CON_SIS con fecha de vencimiento', async () => {
    const consultado = hace(10 * DIA);
    await escenario({ bd: { filas: { [DNI]: fila({ consultado_en: consultado }) } } }, async (svc) => {
        const r = await svc.consultar(DNI);
        assert.equal(r.estado, 'CON_SIS');
        assert.equal(r.tipo, 'SIS');
        assert.equal(r.tiene_seguro, true);
        assert.equal(r.verificado, true);
        assert.equal(r.detalle, 'Afiliación ACTIVO');
        assert.equal(r.consultado_en, consultado.toISOString());
        assert.equal(r.vence_en, new Date(consultado.getTime() + 90 * DIA).toISOString());
        assert.equal(r.recalibrar_desde, null);
    });
});

test('consultar: SIS activo pasado los 90 días → VENCIDO; vigencia configurable', async () => {
    await escenario({ bd: { filas: { [DNI]: fila({ consultado_en: hace(91 * DIA) }) } } }, async (svc) => {
        const r = await svc.consultar(DNI);
        assert.equal(r.estado, 'VENCIDO');
        assert.equal(r.verificado, false);
        assert.match(r.detalle!, /^La verificación del SIS venció el \d{2}\/\d{2}\/\d{4}$/);
    });
    await escenario({ env: { SIS_VIGENCIA_DIAS: '120' }, bd: { filas: { [DNI]: fila({ consultado_en: hace(91 * DIA) }) } } }, async (svc) => {
        assert.equal((await svc.consultar(DNI)).estado, 'CON_SIS');
    });
});

test('consultar: verificado sin SIS → SIN_SIS (sin detalle si la fila no lo tiene)', async () => {
    await escenario({ bd: { filas: { [DNI]: fila({ asegurado: 0, detalle: null }) } } }, async (svc) => {
        const r = await svc.consultar(DNI);
        assert.equal(r.estado, 'SIN_SIS');
        assert.equal(r.tipo, 'NINGUNO');
        assert.equal(r.tiene_seguro, false);
        assert.equal(r.vence_en, null);
        assert.equal(r.detalle, undefined);
    });
});

test('consultar: resultado de demo fuera del modo demo no vale (SIN_VERIFICAR)', async () => {
    await escenario({ bd: { filas: { [DNI]: fila({ fuente: 'SIMULADO' }) } } }, async (svc) => {
        const r = await svc.consultar(DNI);
        assert.equal(r.estado, 'SIN_VERIFICAR');
        assert.equal(r.fuente, 'SIMULADO');
        assert.equal(r.consultado_en, null);
    });
});

test('consultar: verificado hace menos de 24 h no puede recalibrar hasta el día siguiente', async () => {
    const consultado = hace(60 * 60_000);
    await escenario({ bd: { filas: { [DNI]: fila({ consultado_en: consultado }) } } }, async (svc) => {
        const r = await svc.consultar(DNI);
        assert.equal(r.puede_recalibrar, false);
        assert.equal(r.recalibrar_desde, new Date(consultado.getTime() + DIA).toISOString());
    });
});

test('obtenerCache: devuelve solo las verificaciones válidas; lista vacía no consulta la BD', async () => {
    const filas = {
        '11111111': fila({ dni: '11111111' }),
        '22222222': fila({ dni: '22222222', asegurado: 0 }),
        '33333333': fila({ dni: '33333333', verificado: 0 }),
    };
    await escenario({ bd: { filas } }, async (svc, llamadas) => {
        const mapa = await svc.obtenerCache(['11111111', '22222222', '33333333', '44444444']);
        assert.deepEqual([...mapa.keys()].sort(), ['11111111', '22222222']);
        assert.match(llamadas[0].sql, /IN \(\?,\?,\?,\?\)/);

        const vacio = await svc.obtenerCache([]);
        assert.equal(vacio.size, 0);
        assert.equal(llamadas.length, 1);
    });
});

test('estadosDelPaciente: titular con DNI y familiar sin DNI válido', async () => {
    const personas = [
        { id_usuario: '1', es_titular: '1', nombres: 'Ana', apellidos: 'Ríos', parentesco: null, dni: ` ${DNI} ` },
        { id_usuario: 2, es_titular: 0, nombres: null, apellidos: null, parentesco: 'HIJO', dni: null },
        { id_usuario: 3, es_titular: 0, nombres: 'Leo', apellidos: 'Ríos', parentesco: 'HIJO', dni: '123' },
    ];
    await escenario({ bd: { personas, filas: { [DNI]: fila() } } }, async (svc, llamadas) => {
        const r = await svc.estadosDelPaciente(1);
        assert.equal(r.length, 3);
        assert.equal(r[0].es_titular, true);
        assert.equal(r[0].id_usuario, 1);
        assert.equal(r[0].dni, DNI);
        assert.equal(r[0].seguro?.estado, 'CON_SIS');
        assert.deepEqual(r[1], { id_usuario: 2, es_titular: false, nombres: '', apellidos: '', parentesco: 'HIJO', dni: null, seguro: null });
        assert.equal(r[2].dni, null);
        assert.deepEqual(llamadas[1].params, [DNI]);
    });
});

test('puedeGestionarDni: el personal gestiona cualquiera; el paciente solo los suyos', async () => {
    await escenario({}, async (svc, llamadas) => {
        assert.equal(await svc.puedeGestionarDni({ id: 1, rol: 'MEDICO' }, DNI), true);
        assert.equal(llamadas.length, 0);
        assert.equal(await svc.puedeGestionarDni({ id: 1, rol: 'PACIENTE' }, DNI), false);
    });
    await escenario({ bd: { gestionables: [{ id_usuario: 1 }] } }, async (svc) => {
        assert.equal(await svc.puedeGestionarDni({ id: 1, rol: 'PACIENTE' }, DNI), true);
    });
});

// ---------------------------------------------------------------
// iniciarVerificacion (paso 1)
// ---------------------------------------------------------------
test('iniciarVerificacion: DNI inválido lanza 400', async () => {
    await escenario({}, async (svc) => {
        await assert.rejects(svc.iniciarVerificacion('abc', nuevoUsuario()), (e: any) => e.status === 400);
    });
});

test('iniciarVerificacion: abre la sesión del portal y devuelve el Captcha en base64', async () => {
    await escenario({ portal: portalQueResponde('') }, async (svc) => {
        const r = await svc.iniciarVerificacion(DNI, nuevoUsuario());
        assert.deepEqual(r, {
            ok: true, simulado: false, token: 'tok',
            captchaImage: `data:image/png;base64,${Buffer.from('png').toString('base64')}`,
            fechaNacimiento: '1990-05-10',
        });
    });
});

test('iniciarVerificacion: modo demo no contacta al portal; fecha Date se formatea local', async () => {
    await escenario({
        env: { SEGURO_PROVIDER: 'simulado' },
        bd: { persona: { nombres: 'A', apellidos: 'B', fecha_nacimiento: new Date(1985, 0, 7) } },
    }, async (svc) => {
        const r = await svc.iniciarVerificacion(DNI, nuevoUsuario());
        assert.deepEqual(r, { ok: true, simulado: true, token: '', captchaImage: '', fechaNacimiento: '1985-01-07' });
    });
});

test('iniciarVerificacion: el modo demo nunca se activa en producción', async () => {
    await escenario({ env: { SEGURO_PROVIDER: 'simulado', NODE_ENV: 'production' }, portal: portalQueResponde('') }, async (svc) => {
        assert.equal((await svc.iniciarVerificacion(DNI, nuevoUsuario())).simulado, false);
    });
});

test('iniciarVerificacion: persona sin fecha o inexistente devuelve fechaNacimiento null', async () => {
    await escenario({ env: { SEGURO_PROVIDER: 'simulado' }, bd: { persona: { nombres: null, apellidos: null, fecha_nacimiento: null } } }, async (svc) => {
        assert.equal((await svc.iniciarVerificacion(DNI, nuevoUsuario())).fechaNacimiento, null);
    });
    await escenario({ env: { SEGURO_PROVIDER: 'simulado' }, bd: { persona: null } }, async (svc) => {
        assert.equal((await svc.iniciarVerificacion(DNI, nuevoUsuario())).fechaNacimiento, null);
    });
});

test('iniciarVerificacion: si el portal falla responde 503 PORTAL_NO_DISPONIBLE', async () => {
    const portal = { iniciarSesion: async () => { throw new SisPortalError('caido', 'ECONNRESET'); } };
    await escenario({ portal }, async (svc) => {
        await assert.rejects(svc.iniciarVerificacion(DNI, nuevoUsuario()), (e: any) => e.status === 503 && e.codigo === 'PORTAL_NO_DISPONIBLE');
    });
});

test('iniciarVerificacion: DNI ya verificado hoy responde 429 LIMITE_DIARIO', async () => {
    await escenario({ bd: { filas: { [DNI]: fila({ consultado_en: hace(2 * 60 * 60_000) }) } } }, async (svc) => {
        await assert.rejects(svc.iniciarVerificacion(DNI, nuevoUsuario()), (e: any) => e.status === 429 && e.codigo === 'LIMITE_DIARIO' && /ya se verificó hoy/.test(e.message));
    });
});

// ---------------------------------------------------------------
// verificarConCaptcha (paso 2)
// ---------------------------------------------------------------
test('verificarConCaptcha: DNI inválido lanza 400', async () => {
    await escenario({}, async (svc) => {
        await assert.rejects(svc.verificarConCaptcha(datosOk({ dni: '1234' }), nuevoUsuario()), (e: any) => e.status === 400);
    });
});

test('verificarConCaptcha: fecha de nacimiento inválida, futura o anterior a 1900 → 400 FECHA', async () => {
    await escenario({}, async (svc) => {
        for (const f of ['10/05/1990', '1990-13-45', '2999-01-01', '1899-12-31']) {
            await assert.rejects(svc.verificarConCaptcha(datosOk({ fechaNacimiento: f }), nuevoUsuario()), (e: any) => e.status === 400 && e.codigo === 'FECHA', f);
        }
    });
});

test('verificarConCaptcha: DNI sin persona registrada → 404', async () => {
    await escenario({ bd: { persona: null } }, async (svc) => {
        await assert.rejects(svc.verificarConCaptcha(datosOk(), nuevoUsuario()), (e: any) => e.status === 404);
    });
});

test('verificarConCaptcha: modo demo guarda CON_SIS si el DNI está en la lista de asegurados', async () => {
    await escenario({ env: { SEGURO_PROVIDER: 'simulado', SIS_SIMULADO_ASEGURADOS: ` 11111111, ${DNI} ,` } }, async (svc, llamadas) => {
        const r = await svc.verificarConCaptcha(datosOk({ codigoCaptcha: '' }), nuevoUsuario());
        assert.equal(r.estado, 'CON_SIS');
        assert.equal(r.fuente, 'SIMULADO');
        assert.match(r.detalle!, /MODO DEMO: SIS activo/);
        const ins = llamadas.find(l => l.sql.includes('INSERT INTO seguros_consultas'))!;
        assert.deepEqual(ins.params.slice(0, 4), [DNI, 'SIS', 1, 'SIMULADO']);
    });
});

test('verificarConCaptcha: modo demo sin lista de asegurados guarda SIN_SIS', async () => {
    await escenario({ env: { SEGURO_PROVIDER: 'simulado' } }, async (svc) => {
        const r = await svc.verificarConCaptcha(datosOk(), nuevoUsuario());
        assert.equal(r.estado, 'SIN_SIS');
        assert.match(r.detalle!, /MODO DEMO: sin SIS/);
    });
});

test('verificarConCaptcha: Captcha vacío, corto o con símbolos → 400 CAPTCHA', async () => {
    await escenario({}, async (svc) => {
        for (const c of ['', 'ab', 'abc$', '123456789', undefined]) {
            await assert.rejects(svc.verificarConCaptcha(datosOk({ codigoCaptcha: c }), nuevoUsuario()), (e: any) => e.status === 400 && e.codigo === 'CAPTCHA' && /Captcha/.test(e.message));
        }
    });
});

test('verificarConCaptcha: token de sesión inválido → 400 CAPTCHA', async () => {
    await escenario({}, async (svc) => {
        for (const t of [undefined, 'corto', 'token con espacios!!', 'x'.repeat(65)]) {
            await assert.rejects(svc.verificarConCaptcha(datosOk({ token: t }), nuevoUsuario()), (e: any) => e.status === 400 && /sesión de verificación/.test(e.message));
        }
    });
});

test('verificarConCaptcha: error del portal (SisPortalError o genérico) → 503 sin guardar', async () => {
    for (const err of [new SisPortalError('fallo', 'timeout'), new Error('boom')]) {
        const portal = { consultar: async () => { throw err; } };
        await escenario({ portal }, async (svc, llamadas) => {
            await assert.rejects(svc.verificarConCaptcha(datosOk(), nuevoUsuario()), (e: any) => e.status === 503);
            assert.ok(!llamadas.some(l => l.sql.includes('INSERT')));
        });
    }
});

test('verificarConCaptcha: SIS ACTIVO con nombre coincidente guarda CON_SIS', async () => {
    const registro: any[] = [];
    const descifrada = respuestaSIS(CAB, [['PEREZ GARCIA JUAN CARLOS', 'ACTIVO', 'TITULAR']]);
    await escenario({ portal: portalQueResponde(descifrada, registro) }, async (svc, llamadas) => {
        const r = await svc.verificarConCaptcha(datosOk(), nuevoUsuario());
        assert.equal(r.estado, 'CON_SIS');
        assert.equal(r.fuente, 'SIS_SCRAPER');
        assert.equal(r.detalle, 'Afiliación ACTIVO · TITULAR');
        assert.equal(registro[0].token, 'token-valido-123');
        assert.ok(registro[0].trama.endsWith(`${SEP}1990-05-10${SEP}AB12`));
        assert.ok(llamadas.some(l => l.sql.includes('INSERT INTO seguros_consultas')));
    });
});

test('verificarConCaptcha: afiliación INACTIVA guarda SIN_SIS "sin cobertura vigente"', async () => {
    const descifrada = respuestaSIS(['Apellidos y Nombres', 'Estado'], [['PEREZ GARCIA JUAN', 'INACTIVO']]);
    await escenario({ portal: portalQueResponde(descifrada) }, async (svc) => {
        const r = await svc.verificarConCaptcha(datosOk(), nuevoUsuario());
        assert.equal(r.estado, 'SIN_SIS');
        assert.equal(r.detalle, 'Afiliación INACTIVO (sin cobertura vigente)');
    });
    const conRegimen = respuestaSIS(CAB, [['PEREZ GARCIA JUAN', 'INACTIVO', 'DERECHOHABIENTE']]);
    await escenario({ portal: portalQueResponde(conRegimen) }, async (svc) => {
        const r = await svc.verificarConCaptcha(datosOk(), nuevoUsuario());
        assert.equal(r.detalle, 'Afiliación INACTIVO · DERECHOHABIENTE (sin cobertura vigente)');
    });
});

test('verificarConCaptcha: SIS ACTIVO sin régimen informado', async () => {
    const descifrada = respuestaSIS(['Apellidos y Nombres', 'Estado'], [['PEREZ GARCIA JUAN', 'ACTIVO']]);
    await escenario({ portal: portalQueResponde(descifrada) }, async (svc) => {
        assert.equal((await svc.verificarConCaptcha(datosOk(), nuevoUsuario())).detalle, 'Afiliación ACTIVO');
    });
});

test('verificarConCaptcha: portal sin afiliaciones registradas guarda SIN_SIS', async () => {
    await escenario({ portal: portalQueResponde(respuestaSIS(CAB, [])) }, async (svc) => {
        const r = await svc.verificarConCaptcha(datosOk(), nuevoUsuario());
        assert.equal(r.estado, 'SIN_SIS');
        assert.equal(r.detalle, 'El portal no registra afiliación al SIS para este DNI');
    });
});

test('verificarConCaptcha: nombre del portal de otra persona → 409 DATOS_AJENOS sin guardar', async () => {
    const descifrada = respuestaSIS(CAB, [['QUISPE MAMANI ROSA', 'ACTIVO', 'TITULAR']]);
    await escenario({ portal: portalQueResponde(descifrada) }, async (svc, llamadas) => {
        await assert.rejects(svc.verificarConCaptcha(datosOk(), nuevoUsuario()), (e: any) => e.status === 409 && e.codigo === 'DATOS_AJENOS');
        assert.ok(!llamadas.some(l => l.sql.includes('INSERT')));
    });
});

test('verificarConCaptcha: respuesta con estado pero sin columna de nombres → 502', async () => {
    const descifrada = respuestaSIS(['Estado', 'Regimen'], [['ACTIVO', 'SUBSIDIADO']]);
    await escenario({ portal: portalQueResponde(descifrada) }, async (svc) => {
        await assert.rejects(svc.verificarConCaptcha(datosOk(), nuevoUsuario()), (e: any) => e.status === 502 && /confirmar la identidad/.test(e.message));
    });
});

test('verificarConCaptcha: códigos de error del portal y formato no reconocido', async () => {
    const casos: [string, number, string][] = [
        ['-1', 400, 'no coincide con la imagen'],
        ['-2', 400, 'expiró'],
        ['-7', 400, 'código -7'],
        ['basura sin formato', 502, 'No se pudo interpretar'],
    ];
    for (const [resp, status, texto] of casos) {
        await escenario({ portal: portalQueResponde(resp) }, async (svc) => {
            await assert.rejects(svc.verificarConCaptcha(datosOk(), nuevoUsuario()), (e: any) => e.status === status && e.message.includes(texto), resp);
        });
    }
    // Filas sin ningún estado reconocible (cabeceras presentes)
    await escenario({ portal: portalQueResponde(respuestaSIS(CAB, [['PEREZ JUAN', 'RARO', 'X']])) }, async (svc) => {
        await assert.rejects(svc.verificarConCaptcha(datosOk(), nuevoUsuario()), (e: any) => e.codigo === 'RESPUESTA_NO_RECONOCIDA');
    });
});

test('verificarConCaptcha: tras 5 intentos fallidos bloquea al usuario (429) y un éxito lo libera', async () => {
    const usuario = nuevoUsuario();
    await escenario({ portal: portalQueResponde('-1') }, async (svc) => {
        for (let i = 0; i < 5; i++) {
            await assert.rejects(svc.verificarConCaptcha(datosOk(), usuario), (e: any) => e.codigo === 'CAPTCHA');
        }
        await assert.rejects(svc.verificarConCaptcha(datosOk(), usuario), (e: any) => e.status === 429 && e.codigo === 'LIMITE_INTENTOS' && /\d+ minuto/.test(e.message));
        await assert.rejects(svc.iniciarVerificacion(DNI, usuario), (e: any) => e.status === 429);
    });
    // Otro usuario con 4 fallos (valor límite) aún puede intentar y un éxito limpia su contador
    const otro = nuevoUsuario();
    await escenario({ portal: portalQueResponde('-2') }, async (svc) => {
        for (let i = 0; i < 4; i++) await assert.rejects(svc.verificarConCaptcha(datosOk(), otro));
    });
    await escenario({ portal: portalQueResponde(respuestaSIS(CAB, [])) }, async (svc) => {
        assert.equal((await svc.verificarConCaptcha(datosOk(), otro)).estado, 'SIN_SIS');
    });
    await escenario({ portal: portalQueResponde('-1') }, async (svc) => {
        for (let i = 0; i < 4; i++) await assert.rejects(svc.verificarConCaptcha(datosOk(), otro), (e: any) => e.codigo === 'CAPTCHA');
    });
});

// ---------------------------------------------------------------
// avisarVencimientos (cron)
// ---------------------------------------------------------------
test('avisarVencimientos: notifica al titular o al tutor del familiar y marca el aviso', async () => {
    const avisos = [
        { dni: '12345678', consultado_en: hace(85 * DIA), nombres: 'Ana', apellidos: 'Ríos', rol: 'PACIENTE', destinatario: 1 },
        { dni: '87654321', consultado_en: hace(84 * DIA), nombres: 'Leo', apellidos: 'Ríos', rol: 'FAMILIAR', destinatario: '1' },
        { dni: '55555555', consultado_en: hace(84 * DIA), nombres: 'X', apellidos: 'Y', rol: 'FAMILIAR', destinatario: null },
    ];
    await escenario({ bd: { avisos } }, async (svc, llamadas) => {
        assert.equal(await svc.avisarVencimientos(), 2);
        const sel = llamadas[0];
        assert.match(sel.sql, /fuente <> 'SIMULADO'/);
        assert.deepEqual(sel.params, [83, 90]);
        const notifs = llamadas.filter(l => l.sql.includes('INSERT INTO notificaciones'));
        assert.equal(notifs.length, 2);
        assert.match(notifs[0].params[1], /de tu cuenta \(DNI 12\*\*\*\*78\)/);
        assert.match(notifs[1].params[1], /de Leo Ríos \(DNI 87\*\*\*\*21\)/);
        assert.equal(notifs[1].params[0], 1);
        const marcas = llamadas.filter(l => l.sql.includes('UPDATE seguros_consultas'));
        assert.deepEqual(marcas.map(m => m.params[0]), ['12345678', '87654321']);
    });
});

test('avisarVencimientos: en modo demo incluye resultados simulados; sin filas devuelve 0', async () => {
    await escenario({ env: { SEGURO_PROVIDER: 'simulado', SIS_VIGENCIA_DIAS: '30' } }, async (svc, llamadas) => {
        assert.equal(await svc.avisarVencimientos(), 0);
        assert.doesNotMatch(llamadas[0].sql, /SIMULADO/);
        assert.deepEqual(llamadas[0].params, [23, 30]);
    });
});
