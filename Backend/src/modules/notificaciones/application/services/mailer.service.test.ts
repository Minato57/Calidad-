/// <reference types="node" />
// Pruebas unitarias de MailerService (sin BD ni SMTP: getRepository y
// nodemailer.createTransport se reemplazan por dobles de prueba).
import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';

import { AppDataSource } from '../../../../config/datasource';
import { MailerService } from './mailer.service';
import { NOMBRE_INSTITUCION, asuntoCorreo, construirCorreoHTML } from './mailer.template';

// ---------------------------------------------------------------
// Utilidades de aislamiento
// ---------------------------------------------------------------
interface Escenario {
    remitentes?: any[];
    pendientes?: any[];
    conteo?: any[] | null;
    /** correos de remitente cuyo envío falla */
    fallan?: string[];
}

async function escenario(
    opts: Escenario,
    fn: (svc: MailerService, ctx: { enviados: any[]; transportes: any[]; marcados: any[]; queries: string[] }) => Promise<void>,
) {
    const enviados: any[] = [];
    const transportes: any[] = [];
    const marcados: any[] = [];
    const queries: string[] = [];

    const repoFalso = {
        find: async () => opts.remitentes ?? [],
        update: async (criterio: any, cambios: any) => { marcados.push({ criterio, cambios }); },
        manager: {
            query: async (sql: string) => {
                queries.push(sql);
                if (sql.includes('COUNT(*)')) return opts.conteo;
                return opts.pendientes ?? [];
            },
        },
    };

    const getRepoOriginal = AppDataSource.getRepository;
    const createOriginal = (nodemailer as any).createTransport;
    const errorOriginal = console.error;
    (AppDataSource as any).getRepository = () => repoFalso;
    (nodemailer as any).createTransport = (config: any) => {
        transportes.push(config);
        return {
            sendMail: async (mail: any) => {
                if ((opts.fallan ?? []).includes(config.auth.user)) throw new Error('SMTP caído');
                enviados.push(mail);
                return { messageId: 'x' };
            },
        };
    };
    console.error = () => { /* silencio */ };
    try {
        const svc = new MailerService();
        await fn(svc, { enviados, transportes, marcados, queries });
    } finally {
        (AppDataSource as any).getRepository = getRepoOriginal;
        (nodemailer as any).createTransport = createOriginal;
        console.error = errorOriginal;
    }
}

const remitente = (id: number, correo: string, extra: any = {}) => ({
    id_remitente: id, correo, app_password: 'pwd', host: null, puerto: null, nombre_remitente: null, activo: true, prioridad: id, ...extra,
});

const pendiente = (id: number, extra: any = {}) => ({
    id_notificacion: String(id), tipo: 'RECORDATORIO', mensaje: `Mensaje ${id}`, correo: `p${id}@mail.pe`, nombre: 'Ana Ríos', ...extra,
});

// ---------------------------------------------------------------
// enviarPendientes
// ---------------------------------------------------------------
test('enviarPendientes: sin remitentes activos no consulta ni envía nada', async () => {
    await escenario({ pendientes: [pendiente(1)] }, async (svc, ctx) => {
        assert.deepEqual(await svc.enviarPendientes(), { enviados: 0, fallidos: 0, sinCorreo: 0, remitentesActivos: 0 });
        assert.equal(ctx.queries.length, 0);
        assert.equal(ctx.enviados.length, 0);
    });
});

test('enviarPendientes: envía cada pendiente, marca enviado y reutiliza el transporte', async () => {
    await escenario({
        remitentes: [remitente(1, 'a@gmail.com')],
        pendientes: [pendiente(1), pendiente(2, { tipo: 'CANCELACION', nombre: null })],
    }, async (svc, ctx) => {
        const r = await svc.enviarPendientes();
        assert.deepEqual(r, { enviados: 2, fallidos: 0, sinCorreo: 0, remitentesActivos: 1 });
        assert.equal(ctx.transportes.length, 1);
        assert.deepEqual(ctx.transportes[0], { host: 'smtp.gmail.com', port: 587, secure: false, auth: { user: 'a@gmail.com', pass: 'pwd' } });
        assert.equal(ctx.enviados[0].from, `"${NOMBRE_INSTITUCION}" <a@gmail.com>`);
        assert.equal(ctx.enviados[0].to, 'p1@mail.pe');
        assert.equal(ctx.enviados[0].subject, asuntoCorreo('RECORDATORIO'));
        assert.match(ctx.enviados[0].html, /Hola Ana Ríos,/);
        assert.match(ctx.enviados[0].html, /Mensaje 1/);
        assert.match(ctx.enviados[1].subject, /^Cancelación de tu cita/);
        assert.match(ctx.enviados[1].html, /Hola,<\/p>/);
        assert.deepEqual(ctx.marcados.map(m => m.criterio), [{ id_notificacion: 1 }, { id_notificacion: 2 }]);
        assert.deepEqual(ctx.marcados[0].cambios, { correo_enviado: true });
    });
});

test('enviarPendientes: usuarios sin correo se cuentan aparte y no se marcan', async () => {
    await escenario({ remitentes: [remitente(1, 'a@gmail.com')], pendientes: [pendiente(1, { correo: null }), pendiente(2, { correo: '' })] }, async (svc, ctx) => {
        assert.deepEqual(await svc.enviarPendientes(), { enviados: 0, fallidos: 0, sinCorreo: 2, remitentesActivos: 1 });
        assert.equal(ctx.marcados.length, 0);
    });
});

test('enviarPendientes: FAILOVER al segundo remitente cuando el primero falla (SSL 465)', async () => {
    await escenario({
        remitentes: [remitente(1, 'malo@gmail.com'), remitente(2, 'bueno@outlook.com', { host: 'smtp.office365.com', puerto: 465, nombre_remitente: 'CareNest' })],
        pendientes: [pendiente(1)],
        fallan: ['malo@gmail.com'],
    }, async (svc, ctx) => {
        assert.deepEqual(await svc.enviarPendientes(), { enviados: 1, fallidos: 0, sinCorreo: 0, remitentesActivos: 2 });
        assert.deepEqual(ctx.transportes[1], { host: 'smtp.office365.com', port: 465, secure: true, auth: { user: 'bueno@outlook.com', pass: 'pwd' } });
        assert.equal(ctx.enviados[0].from, '"CareNest" <bueno@outlook.com>');
    });
});

test('enviarPendientes: si todos los remitentes fallan cuenta el fallo y no marca enviado', async () => {
    await escenario({ remitentes: [remitente(1, 'a@x.pe'), remitente(2, 'b@x.pe')], pendientes: [pendiente(1)], fallan: ['a@x.pe', 'b@x.pe'] }, async (svc, ctx) => {
        assert.deepEqual(await svc.enviarPendientes(), { enviados: 0, fallidos: 1, sinCorreo: 0, remitentesActivos: 2 });
        assert.equal(ctx.marcados.length, 0);
    });
});

test('enviarPendientes: sin pendientes devuelve ceros con los remitentes activos', async () => {
    await escenario({ remitentes: [remitente(1, 'a@x.pe')], pendientes: [] }, async (svc) => {
        assert.deepEqual(await svc.enviarPendientes(), { enviados: 0, fallidos: 0, sinCorreo: 0, remitentesActivos: 1 });
    });
});

// ---------------------------------------------------------------
// contarPendientes
// ---------------------------------------------------------------
test('contarPendientes: devuelve el total o 0 si la consulta no trae filas', async () => {
    await escenario({ conteo: [{ total: '7' }] }, async (svc) => {
        assert.equal(await svc.contarPendientes(), 7);
    });
    await escenario({ conteo: [] }, async (svc) => {
        assert.equal(await svc.contarPendientes(), 0);
    });
    await escenario({ conteo: null }, async (svc) => {
        assert.equal(await svc.contarPendientes(), 0);
    });
});

// ---------------------------------------------------------------
// enviarCorreoDirecto
// ---------------------------------------------------------------
test('enviarCorreoDirecto: envía con el primer remitente que funcione', async () => {
    await escenario({ remitentes: [remitente(1, 'a@x.pe'), remitente(2, 'b@x.pe')], fallan: ['a@x.pe'] }, async (svc, ctx) => {
        assert.equal(await svc.enviarCorreoDirecto('dest@x.pe', 'Asunto', '<p>hola</p>'), true);
        assert.equal(ctx.enviados.length, 1);
        assert.deepEqual(ctx.enviados[0], { from: `"${NOMBRE_INSTITUCION}" <b@x.pe>`, to: 'dest@x.pe', subject: 'Asunto', html: '<p>hola</p>' });
    });
});

test('enviarCorreoDirecto: devuelve false si no hay remitentes o todos fallan', async () => {
    await escenario({ remitentes: [] }, async (svc) => {
        assert.equal(await svc.enviarCorreoDirecto('d@x.pe', 'A', 'h'), false);
    });
    await escenario({ remitentes: [remitente(1, 'a@x.pe', { nombre_remitente: 'X' })], fallan: ['a@x.pe'] }, async (svc, ctx) => {
        assert.equal(await svc.enviarCorreoDirecto('d@x.pe', 'A', 'h'), false);
        assert.equal(ctx.enviados.length, 0);
    });
});

// ---------------------------------------------------------------
// mailer.template (usado indirectamente por el servicio)
// ---------------------------------------------------------------
test('asuntoCorreo: asunto específico por tipo y genérico para tipos desconocidos', () => {
    assert.match(asuntoCorreo('CANCELACION'), /^Cancelación/);
    assert.match(asuntoCorreo('RECORDATORIO'), /^Recordatorio/);
    assert.match(asuntoCorreo('SEGURO'), /SIS/);
    assert.match(asuntoCorreo('SANCION'), /asistencia/);
    assert.match(asuntoCorreo('BLOQUEO_CUENTA'), /suspendida/);
    assert.match(asuntoCorreo('OTRO'), /^Notificación/);
    assert.match(asuntoCorreo(''), /^Notificación/);
});

test('construirCorreoHTML: documento HTML con institución, saludo y mensaje', () => {
    const html = construirCorreoHTML('Luis', 'Tu cita es mañana');
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes(NOMBRE_INSTITUCION));
    assert.ok(html.includes('Hola Luis,'));
    assert.ok(html.includes('Tu cita es mañana'));
    assert.ok(!html.includes('<img'));
    assert.ok(construirCorreoHTML('', 'm').includes('Hola,'));
});
