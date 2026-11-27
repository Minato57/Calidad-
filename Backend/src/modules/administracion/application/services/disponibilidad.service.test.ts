/// <reference types="node" />
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';
import { DisponibilidadService } from './disponibilidad.service';

// ------------------------------------------------------------
// Dobles de prueba: repositorios TypeORM, query builder,
// AppDataSource.query y AppDataSource.transaction (sin BD).
// ------------------------------------------------------------
const originales = {
    getRepository: AppDataSource.getRepository,
    query: AppDataSource.query,
    transaction: AppDataSource.transaction,
};

let txQueries: { sql: string; params: any[] }[];
let dsQueries: { sql: string; params: any[] }[];
let pagos: Record<number, number>;         // id_cita -> monto pagado
let afectadosReapertura: any[];

beforeEach(() => {
    txQueries = [];
    dsQueries = [];
    pagos = {};
    afectadosReapertura = [];
    (AppDataSource as any).getRepository = () => ({});
    (AppDataSource as any).transaction = async (cb: any) => cb({
        query: async (sql: string, params: any[]) => { txQueries.push({ sql, params }); },
    });
    (AppDataSource as any).query = async (sql: string, params: any[]) => {
        dsQueries.push({ sql, params });
        if (sql.includes('FROM pagos')) {
            const monto = pagos[params[0]];
            return monto === undefined ? [] : [{ monto }];
        }
        if (sql.includes('SELECT DISTINCT')) return afectadosReapertura;
        return [];
    };
});

afterEach(() => {
    (AppDataSource as any).getRepository = originales.getRepository;
    (AppDataSource as any).query = originales.query;
    (AppDataSource as any).transaction = originales.transaction;
});

function fecha(dias: number): string {
    const d = new Date();
    d.setDate(d.getDate() + dias);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fechaDate(dias: number): Date {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + dias);
    return d;
}

function repoEntidad(filas: any[]) {
    const updates: { criterio: any; cambios: any }[] = [];
    return {
        updates,
        find: async () => filas,
        update: async (criterio: any, cambios: any) => { updates.push({ criterio, cambios }); },
    };
}

function repoCitas(citasPorConsulta: any[][]) {
    const consultas: { where: any[]; andWhere: any[] }[] = [];
    let i = 0;
    return {
        consultas,
        createQueryBuilder: () => {
            const registro = { where: [] as any[], andWhere: [] as any[] };
            consultas.push(registro);
            const qb: any = {
                innerJoin: () => qb,
                where: (...a: any[]) => { registro.where.push(a); return qb; },
                andWhere: (...a: any[]) => { registro.andWhere.push(a); return qb; },
                select: () => qb,
                getRawMany: async () => citasPorConsulta[i++] ?? [],
            };
            return qb;
        },
    };
}

function repoNotif() {
    const guardadas: any[] = [];
    return { guardadas, create: (d: any) => ({ ...d }), save: async (n: any) => { guardadas.push(n); return n; } };
}

function crearServicio(especialidades: any[], medicos: any[], citasPorConsulta: any[][] = []) {
    const svc = new DisponibilidadService();
    const esp = repoEntidad(especialidades);
    const med = repoEntidad(medicos);
    const citas = repoCitas(citasPorConsulta);
    const notif = repoNotif();
    Object.assign(svc as any, { especialidadRepo: esp, medicoRepo: med, citaRepo: citas, notifRepo: notif });
    return { svc, esp, med, citas, notif };
}

// ================= ESPECIALIDADES =================
test('sin especialidades ni médicos no hace nada y devuelve contadores en cero', async () => {
    const { svc, notif } = crearServicio([], []);
    assert.deepEqual(await svc.ejecutarRevisionDiaria(), { citasCanceladas: 0, avisosEnviados: 0 });
    assert.equal(notif.guardadas.length, 0);
});

test('especialidad sin fechas programadas: no cancela ni actualiza', async () => {
    const { svc, esp, citas } = crearServicio([{ id_especialidad: 1, nombre: 'X', estado: 'ACTIVA' }], []);
    await svc.ejecutarRevisionDiaria();
    assert.equal(citas.consultas.length, 0);
    assert.equal(esp.updates.length, 0);
});

test('especialidad inhabilitada desde ayer (sin reapertura): cancela todas las citas, libera horarios, notifica saldo y la apaga', async () => {
    pagos[11] = 50;
    const { svc, esp, citas, notif } = crearServicio(
        [{ id_especialidad: 3, nombre: 'Dermatología', estado: 'ACTIVA', fecha_inhabilitacion: fechaDate(-1), fecha_habilitacion: null }],
        [],
        [[{ id_cita: '10', id_usuario: '100' }, { id_cita: '11', id_usuario: '101' }]],
    );
    const r = await svc.ejecutarRevisionDiaria();
    assert.deepEqual(r, { citasCanceladas: 2, avisosEnviados: 0 });

    // Sin 'hasta' no se agrega la condición h.fecha < :hasta
    assert.equal(citas.consultas[0].andWhere.length, 2);
    assert.deepEqual(citas.consultas[0].where[0][1], { idEsp: 3 });
    assert.deepEqual(citas.consultas[0].andWhere[0][1], { desde: fecha(-1) });

    // Cada cita: UPDATE citas + liberar horario dentro de la transacción
    assert.equal(txQueries.length, 4);
    assert.deepEqual(txQueries.map(q => q.params[0]), [10, 10, 11, 11]);

    assert.equal(notif.guardadas.length, 2);
    assert.equal(notif.guardadas[0].id_usuario, 100);
    assert.equal(notif.guardadas[0].id_cita, 10);
    assert.equal(notif.guardadas[0].tipo, 'CANCELACION');
    assert.equal(notif.guardadas[0].mensaje,
        'Tu cita de Dermatología fue cancelada porque la especialidad no atenderá en esa fecha.');
    assert.match(notif.guardadas[1].mensaje, /Tu pago de S\/ 50\.00 queda como saldo a favor/);

    assert.deepEqual(esp.updates, [{ criterio: { id_especialidad: 3 }, cambios: { estado: 'INACTIVA' } }]);
});

test('especialidad con inhabilitación futura y reapertura lejana: cancela solo el rango y sigue ACTIVA', async () => {
    const { svc, esp, citas, notif } = crearServicio(
        [{ id_especialidad: 4, nombre: 'Cardiología', estado: 'ACTIVA',
            fecha_inhabilitacion: fecha(2), fecha_habilitacion: fecha(20), aviso_habilitacion_enviado: 0 }],
        [],
        [[{ id_cita: 20, id_usuario: 200 }]],
    );
    const r = await svc.ejecutarRevisionDiaria();
    assert.deepEqual(r, { citasCanceladas: 1, avisosEnviados: 0 });
    assert.deepEqual(citas.consultas[0].andWhere[2][1], { hasta: fecha(20) });
    assert.equal(notif.guardadas[0].mensaje,
        `Tu cita de Cardiología fue cancelada porque la especialidad no atenderá en esa fecha. Podrás reservar nuevamente desde el ${fecha(20)}.`);
    assert.equal(esp.updates.length, 0);
});

test('especialidad ya INACTIVA con inhabilitación vigente: no se vuelve a apagar', async () => {
    const { svc, esp } = crearServicio(
        [{ id_especialidad: 4, nombre: 'C', estado: 'INACTIVA', fecha_inhabilitacion: fecha(-3), fecha_habilitacion: null }],
        [],
    );
    await svc.ejecutarRevisionDiaria();
    assert.equal(esp.updates.length, 0);
});

test('aviso de reapertura: valor límite exactamente 5 días antes envía aviso a los afectados (desde últimos 60 días si no hay cierre)', async () => {
    afectadosReapertura = [{ id_usuario: '300' }, { id_usuario: '301' }];
    const { svc, esp, notif } = crearServicio(
        [{ id_especialidad: 5, nombre: 'Pediatría', estado: 'INACTIVA',
            fecha_inhabilitacion: null, fecha_habilitacion: fecha(5), aviso_habilitacion_enviado: 0 }],
        [],
    );
    const r = await svc.ejecutarRevisionDiaria();
    assert.deepEqual(r, { citasCanceladas: 0, avisosEnviados: 1 });

    const consulta = dsQueries.find(q => q.sql.includes('SELECT DISTINCT'))!;
    assert.match(consulta.sql, /m\.id_especialidad = \?/);
    assert.deepEqual(consulta.params, [5, fecha(-60), fecha(5)]);

    assert.equal(notif.guardadas.length, 2);
    assert.equal(notif.guardadas[0].tipo, 'RECORDATORIO');
    assert.equal(notif.guardadas[0].id_cita, null);
    assert.equal(notif.guardadas[0].mensaje, `La especialidad Pediatría estará disponible desde el ${fecha(5)}. ¡Ya puedes agendar tu cita!`);
    assert.deepEqual(esp.updates, [{ criterio: { id_especialidad: 5 }, cambios: { aviso_habilitacion_enviado: 1 } }]);
});

test('aviso de reapertura: 6 días antes todavía no se envía', async () => {
    const { svc, esp } = crearServicio(
        [{ id_especialidad: 5, nombre: 'P', estado: 'INACTIVA', fecha_habilitacion: fecha(6), aviso_habilitacion_enviado: 0 }],
        [],
    );
    assert.deepEqual(await svc.ejecutarRevisionDiaria(), { citasCanceladas: 0, avisosEnviados: 0 });
    assert.equal(esp.updates.length, 0);
});

test('aviso ya enviado (bandera 1) no se repite', async () => {
    const { svc, esp } = crearServicio(
        [{ id_especialidad: 5, nombre: 'P', estado: 'INACTIVA', fecha_habilitacion: fecha(2), aviso_habilitacion_enviado: 1 }],
        [],
    );
    assert.deepEqual(await svc.ejecutarRevisionDiaria(), { citasCanceladas: 0, avisosEnviados: 0 });
    assert.equal(esp.updates.length, 0);
});

test('día de reapertura de la especialidad: avisa (usando la fecha de cierre) y la reactiva limpiando fechas', async () => {
    afectadosReapertura = [{ id_usuario: 9 }];
    const { svc, esp } = crearServicio(
        [{ id_especialidad: 6, nombre: 'Neurología', estado: 'INACTIVA',
            fecha_inhabilitacion: fecha(-10), fecha_habilitacion: fecha(0), aviso_habilitacion_enviado: 0 }],
        [],
        [[]],
    );
    const r = await svc.ejecutarRevisionDiaria();
    assert.deepEqual(r, { citasCanceladas: 0, avisosEnviados: 1 });
    assert.deepEqual(dsQueries.find(q => q.sql.includes('SELECT DISTINCT'))!.params, [6, fecha(-10), fecha(0)]);
    assert.deepEqual(esp.updates[esp.updates.length - 1], {
        criterio: { id_especialidad: 6 },
        cambios: { estado: 'ACTIVA', fecha_inhabilitacion: null, fecha_habilitacion: null, aviso_habilitacion_enviado: 0 },
    });
});

// ================= MÉDICOS =================
test('médico inhabilitado hoy sin estado definido (por defecto ACTIVO): cancela sus citas y lo apaga', async () => {
    pagos[40] = 35.5;
    const { svc, med, citas, notif } = crearServicio(
        [],
        [{ id_medico: 8, nombres: 'Juan', apellidos: 'Pérez', fecha_inhabilitacion: fecha(0), fecha_habilitacion: null }],
        [[{ id_cita: 40, id_usuario: 400 }]],
    );
    const r = await svc.ejecutarRevisionDiaria();
    assert.deepEqual(r, { citasCanceladas: 1, avisosEnviados: 0 });
    assert.deepEqual(citas.consultas[0].where[0][1], { idMedico: 8 });
    assert.equal(citas.consultas[0].andWhere.length, 2);
    assert.equal(notif.guardadas[0].mensaje,
        'Tu cita con el Dr. Juan Pérez fue cancelada porque no atenderá en esa fecha. Tu pago de S/ 35.50 queda como saldo a favor para tu próxima reserva.');
    assert.deepEqual(med.updates, [{ criterio: { id_medico: 8 }, cambios: { estado: 'INACTIVO' } }]);
});

test('médico con inhabilitación futura y reapertura: cancela solo el rango y no lo apaga aún', async () => {
    const { svc, med, citas, notif } = crearServicio(
        [],
        [{ id_medico: 9, nombres: 'Ana', apellidos: 'Ruiz', estado: 'ACTIVO',
            fecha_inhabilitacion: fechaDate(3), fecha_habilitacion: fechaDate(30), aviso_habilitacion_enviado: 0 }],
        [[{ id_cita: 41, id_usuario: 401 }]],
    );
    await svc.ejecutarRevisionDiaria();
    assert.deepEqual(citas.consultas[0].andWhere[2][1], { hasta: fecha(30) });
    assert.equal(notif.guardadas[0].mensaje,
        `Tu cita con el Dr. Ana Ruiz fue cancelada porque no atenderá en esa fecha. Podrás reservar nuevamente desde el ${fecha(30)}.`);
    assert.equal(med.updates.length, 0);
});

test('médico INACTIVO con reapertura en 3 días: avisa a afectados por id_medico', async () => {
    afectadosReapertura = [{ id_usuario: 77 }];
    const { svc, med, notif } = crearServicio(
        [],
        [{ id_medico: 10, nombres: 'Luis', apellidos: 'Soto', estado: 'INACTIVO',
            fecha_inhabilitacion: null, fecha_habilitacion: fecha(3), aviso_habilitacion_enviado: 0 }],
    );
    const r = await svc.ejecutarRevisionDiaria();
    assert.deepEqual(r, { citasCanceladas: 0, avisosEnviados: 1 });
    const consulta = dsQueries.find(q => q.sql.includes('SELECT DISTINCT'))!;
    assert.match(consulta.sql, /h\.id_medico = \?/);
    assert.deepEqual(consulta.params, [10, fecha(-60), fecha(3)]);
    assert.equal(notif.guardadas[0].mensaje, `El Dr. Luis Soto estará disponible desde el ${fecha(3)}. ¡Ya puedes agendar tu cita!`);
    assert.deepEqual(med.updates, [{ criterio: { id_medico: 10 }, cambios: { aviso_habilitacion_enviado: 1 } }]);
});

test('médico: aviso pendiente pero aún lejano (10 días) no se envía', async () => {
    const { svc, med } = crearServicio(
        [],
        [{ id_medico: 10, nombres: 'L', apellidos: 'S', estado: 'INACTIVO', fecha_habilitacion: fecha(10), aviso_habilitacion_enviado: 0 }],
    );
    assert.deepEqual(await svc.ejecutarRevisionDiaria(), { citasCanceladas: 0, avisosEnviados: 0 });
    assert.equal(med.updates.length, 0);
});

test('médico: fecha de reapertura ya pasada lo reactiva y limpia fechas (aviso ya enviado)', async () => {
    const { svc, med } = crearServicio(
        [],
        [{ id_medico: 11, nombres: 'M', apellidos: 'N', estado: 'INACTIVO',
            fecha_inhabilitacion: fecha(-20), fecha_habilitacion: fecha(-1), aviso_habilitacion_enviado: 1 }],
        [[]],
    );
    const r = await svc.ejecutarRevisionDiaria();
    assert.deepEqual(r, { citasCanceladas: 0, avisosEnviados: 0 });
    assert.deepEqual(med.updates, [{
        criterio: { id_medico: 11 },
        cambios: { estado: 'ACTIVO', fecha_inhabilitacion: null, fecha_habilitacion: null, aviso_habilitacion_enviado: 0 },
    }]);
});

test('acumula cancelaciones y avisos de especialidades y médicos en una misma corrida', async () => {
    afectadosReapertura = [];
    const { svc } = crearServicio(
        [{ id_especialidad: 1, nombre: 'E', estado: 'ACTIVA', fecha_inhabilitacion: fecha(1), fecha_habilitacion: fecha(4), aviso_habilitacion_enviado: 0 }],
        [{ id_medico: 2, nombres: 'A', apellidos: 'B', estado: 'ACTIVO', fecha_inhabilitacion: fecha(1), fecha_habilitacion: fecha(2), aviso_habilitacion_enviado: 0 }],
        [[{ id_cita: 1, id_usuario: 1 }], [{ id_cita: 2, id_usuario: 2 }, { id_cita: 3, id_usuario: 3 }]],
    );
    assert.deepEqual(await svc.ejecutarRevisionDiaria(), { citasCanceladas: 3, avisosEnviados: 2 });
});
