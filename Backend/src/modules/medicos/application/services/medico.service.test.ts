/// <reference types="node" />
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

// Secreto SOLO para pruebas (>= 32 bytes, como exige config/security.ts)
process.env.JWT_SECRET = 'test-secret-solo-para-pruebas-unitarias-0123456789';

import { AppDataSource } from '../../../../config/datasource';

// Sin BD: SeguroService/MailerService piden repositorios al instanciarse.
const getRepositoryOriginal = AppDataSource.getRepository;
(AppDataSource as any).getRepository = () => ({});
after(() => { (AppDataSource as any).getRepository = getRepositoryOriginal; });

import { MedicoService } from './medico.service';
import { firmarAtencion } from '../../domain/firma-receta';
import { getJwtSecret } from '../../../../config/security';

const PERFIL = { id_medico: 3, nombres: 'Rosa', apellidos: 'Díaz', cmp: '12345', especialidad: 'Pediatría' };

const CITA = {
    id_cita: 50, estado: 'RESERVADA', ya_atendida: false, correo: 'paciente@mail.pe',
    paciente: 'Carlos <Ruiz>', paciente_dni: '12345678', titular_nombres: null, fecha: '2026-11-26',
};

function crearServicio(opts: {
    perfil?: any; citas?: any[]; cache?: Map<string, any>; cita?: any; enviado?: boolean; verificar?: any;
} = {}) {
    const registro: any = { guardadas: [] as any[], marcados: [] as number[], correos: [] as any[], cacheDnis: null, citasDelDia: null };
    const svc = new MedicoService();
    (svc as any).repo = {
        perfilPorUsuario: async () => ('perfil' in opts ? opts.perfil : PERFIL),
        citasDelDia: async (idMedico: number, fecha: string) => { registro.citasDelDia = [idMedico, fecha]; return opts.citas ?? []; },
        citaParaAtencion: async () => ('cita' in opts ? opts.cita : { ...CITA }),
        guardarAtencion: async (d: any) => { registro.guardadas.push(d); return 900; },
        marcarCorreoEnviado: async (id: number) => { registro.marcados.push(id); },
        verificarCodigo: async (c: string) => { registro.codigoConsultado = c; return opts.verificar ?? null; },
    };
    (svc as any).seguroService = {
        obtenerCache: async (dnis: string[]) => { registro.cacheDnis = dnis; return opts.cache ?? new Map(); },
    };
    (svc as any).mailer = {
        enviarCorreoDirecto: async (para: string, asunto: string, html: string) => {
            registro.correos.push({ para, asunto, html });
            return opts.enviado ?? true;
        },
    };
    return { svc, registro };
}

// ---------------- perfil ----------------
test('perfil: cuenta no vinculada a médico', async () => {
    const { svc } = crearServicio({ perfil: null });
    const r = await svc.perfil(1);
    assert.equal(r.ok, false);
    assert.match((r as any).mensaje, /no está vinculada a un médico/);
});

test('perfil: devuelve el perfil del médico', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.perfil(1), { ok: true, perfil: PERFIL });
});

// ---------------- citasDelDia ----------------
test('citasDelDia: cuenta no vinculada', async () => {
    const { svc } = crearServicio({ perfil: undefined });
    assert.equal((await svc.citasDelDia(1, '2026-11-26')).ok, false);
});

test('citasDelDia: enriquece con el seguro en caché y deduplica DNIs', async () => {
    const citas = [
        { id_cita: 1, paciente_dni: '11111111' },
        { id_cita: 2, paciente_dni: '11111111' },
        { id_cita: 3, paciente_dni: '22222222' },
    ];
    const cache = new Map([['11111111', { tipo: 'SIS', tiene_seguro: true, verificado: true, extra: 'x' }]]);
    const { svc, registro } = crearServicio({ citas, cache });
    const r: any = await svc.citasDelDia(7, '2026-11-26');
    assert.equal(r.ok, true);
    assert.equal(r.total, 3);
    assert.equal(r.fecha, '2026-11-26');
    assert.deepEqual(registro.citasDelDia, [3, '2026-11-26']);
    assert.deepEqual(registro.cacheDnis, ['11111111', '22222222']);
    assert.deepEqual(r.citas[0].seguro, { tipo: 'SIS', tiene_seguro: true, verificado: true });
    assert.equal(r.citas[2].seguro, null);
});

test('citasDelDia: agenda vacía devuelve total 0', async () => {
    const { svc } = crearServicio({ citas: [] });
    const r: any = await svc.citasDelDia(7, '2026-11-27');
    assert.equal(r.total, 0);
    assert.deepEqual(r.citas, []);
});

// ---------------- atenderCita: validaciones ----------------
test('atenderCita: 403 si la cuenta no está vinculada a un médico', async () => {
    const { svc } = crearServicio({ perfil: null });
    const r = await svc.atenderCita(1, 50, { diagnostico: 'x' } as any);
    assert.equal(r.status, 403);
});

test('atenderCita: 404 si la cita no está en su agenda', async () => {
    const { svc } = crearServicio({ cita: null });
    const r = await svc.atenderCita(1, 50, { diagnostico: 'x' } as any);
    assert.equal(r.status, 404);
});

for (const estado of ['CANCELADA', 'FALTA']) {
    test(`atenderCita: 409 para cita en estado no atendible ${estado}`, async () => {
        const { svc, registro } = crearServicio({ cita: { ...CITA, estado } });
        const r = await svc.atenderCita(1, 50, { diagnostico: 'x' } as any);
        assert.equal(r.status, 409);
        assert.equal(r.mensaje, `No se puede atender una cita en estado ${estado}`);
        assert.equal(registro.guardadas.length, 0);
    });
}

test('atenderCita: 409 si la cita ya fue atendida', async () => {
    const { svc } = crearServicio({ cita: { ...CITA, ya_atendida: 1 } });
    const r = await svc.atenderCita(1, 50, { diagnostico: 'x' } as any);
    assert.deepEqual(r, { ok: false, status: 409, mensaje: 'Esta cita ya fue atendida' });
});

// ---------------- atenderCita: flujo feliz ----------------
test('atenderCita: guarda atención firmada, envía receta HTML escapada y marca el correo enviado', async () => {
    const urlOriginal = process.env.BACKEND_PUBLIC_URL;
    process.env.BACKEND_PUBLIC_URL = 'https://api.carenest.pe/';
    try {
        const { svc, registro } = crearServicio();
        const r: any = await svc.atenderCita(1, 50, {
            diagnostico: '  Faringitis  ', receta: ' Amoxicilina 500mg ', indicaciones: ' Reposo <3 días> ',
        } as any);

        assert.equal(r.ok, true);
        assert.equal(r.status, 201);
        assert.equal(r.id_atencion, 900);
        assert.equal(r.correo_enviado, true);
        assert.equal(r.correo_destino, 'paciente@mail.pe');
        assert.equal(r.mensaje, 'Atención registrada y receta enviada a paciente@mail.pe');

        const g = registro.guardadas[0];
        assert.equal(g.diagnostico, 'Faringitis');
        assert.equal(g.receta, 'Amoxicilina 500mg');
        assert.equal(g.indicaciones, 'Reposo <3 días>');
        assert.equal(g.emitido.getMilliseconds(), 0); // truncado a segundos
        assert.equal(g.codigo, firmarAtencion(getJwtSecret(), {
            id_cita: 50, id_medico: 3, diagnostico: 'Faringitis', receta: 'Amoxicilina 500mg', indicaciones: 'Reposo <3 días>', emitido: g.emitido,
        }));
        assert.equal(r.codigo_verificacion, g.codigo);
        assert.match(g.codigo, /^[0-9A-F]{16}$/);

        const correo = registro.correos[0];
        assert.equal(correo.para, 'paciente@mail.pe');
        assert.equal(correo.asunto, 'Diagnóstico y receta médica - Pediatría');
        assert.ok(correo.html.includes(`https://api.carenest.pe/medico/verificar/${g.codigo}`));
        assert.ok(correo.html.includes('Carlos &lt;Ruiz&gt;'));     // saludo con el nombre del paciente, escapado
        assert.ok(!correo.html.includes('Carlos <Ruiz>'));
        assert.ok(correo.html.includes('Amoxicilina 500mg'));
        assert.ok(correo.html.includes('Reposo &lt;3 días&gt;'));
        assert.ok(correo.html.includes('CMP 12345'));
        assert.deepEqual(registro.marcados, [900]);
    } finally {
        if (urlOriginal === undefined) delete process.env.BACKEND_PUBLIC_URL;
        else process.env.BACKEND_PUBLIC_URL = urlOriginal;
    }
});

test('atenderCita: correo_destino del DTO tiene prioridad; sin receta/indicaciones/cmp y URL por defecto', async () => {
    const urlOriginal = process.env.BACKEND_PUBLIC_URL;
    delete process.env.BACKEND_PUBLIC_URL;
    try {
        const { svc, registro } = crearServicio({
            perfil: { ...PERFIL, cmp: null },
            cita: { ...CITA, titular_nombres: 'María Titular' },
        });
        const r: any = await svc.atenderCita(1, 50, {
            diagnostico: 'Control sano', receta: '   ', indicaciones: '', correo_destino: '  otro@mail.pe ',
        } as any);
        assert.equal(r.correo_destino, 'otro@mail.pe');
        const g = registro.guardadas[0];
        assert.equal(g.receta, null);
        assert.equal(g.indicaciones, null);
        const html: string = registro.correos[0].html;
        assert.ok(html.includes('http://localhost:3000/medico/verificar/'));
        assert.ok(html.includes('María Titular'));
        assert.ok(!html.includes('CMP'));
        assert.ok(!html.includes('Tratamiento / Receta'));
        assert.ok(!html.includes('Indicaciones y Recomendaciones'));
    } finally {
        if (urlOriginal !== undefined) process.env.BACKEND_PUBLIC_URL = urlOriginal;
    }
});

test('atenderCita: si el correo falla, la atención queda guardada y no se marca como enviada', async () => {
    const { svc, registro } = crearServicio({ enviado: false });
    const r: any = await svc.atenderCita(1, 50, { diagnostico: 'Gripe' } as any);
    assert.equal(r.ok, true);
    assert.equal(r.correo_enviado, false);
    assert.match(r.mensaje, /no se pudo despachar el correo a paciente@mail\.pe/);
    assert.equal(registro.guardadas.length, 1);
    assert.deepEqual(registro.marcados, []);
});

test('atenderCita: sin correo de paciente registra la atención sin enviar correo', async () => {
    const { svc, registro } = crearServicio({ cita: { ...CITA, correo: null } });
    const r: any = await svc.atenderCita(1, 50, { diagnostico: 'Gripe' } as any);
    assert.equal(r.mensaje, 'Atención registrada exitosamente (sin correo de paciente)');
    assert.equal(r.correo_destino, null);
    assert.equal(r.correo_enviado, false);
    assert.equal(registro.correos.length, 0);
    assert.equal(registro.guardadas[0].correo, null);
});

// ---------------- verificarReceta ----------------
const emitido = new Date('2026-11-20T15:30:00.000Z');
const datosAtencion = {
    id_cita: 50, id_medico: 3, diagnostico: 'Faringitis', receta: 'Amoxicilina', indicaciones: null,
    fecha_atencion: emitido, medico: 'Rosa Díaz', cmp: '12345', especialidad: 'Pediatría',
};
const codigoValido = firmarAtencion(process.env.JWT_SECRET!, {
    id_cita: 50, id_medico: 3, diagnostico: 'Faringitis', receta: 'Amoxicilina', indicaciones: null, emitido,
});

test('verificarReceta: código inexistente devuelve valida=false', async () => {
    const { svc, registro } = crearServicio({ verificar: null });
    assert.deepEqual(await svc.verificarReceta('abcdef'), { ok: true, valida: false });
    assert.equal(registro.codigoConsultado, 'ABCDEF');
});

test('verificarReceta: receta íntegra (código en minúsculas también es aceptado)', async () => {
    const { svc } = crearServicio({ verificar: datosAtencion });
    const r: any = await svc.verificarReceta(codigoValido.toLowerCase());
    assert.equal(r.valida, true);
    assert.match(r.mensaje, /Receta auténtica/);
    assert.equal(r.medico, 'Rosa Díaz');
    assert.equal(r.cmp, '12345');
    assert.equal(r.especialidad, 'Pediatría');
    assert.equal(r.fecha_emision, '2026-11-20T15:30:00.000Z');
    // No expone datos clínicos
    assert.equal(r.diagnostico, undefined);
});

test('verificarReceta: registro alterado después de emitirse es inválido', async () => {
    const { svc } = crearServicio({ verificar: { ...datosAtencion, diagnostico: 'Diagnóstico modificado' } });
    const r: any = await svc.verificarReceta(codigoValido);
    assert.equal(r.valida, false);
    assert.match(r.mensaje, /fue modificado después de emitirse/);
});
