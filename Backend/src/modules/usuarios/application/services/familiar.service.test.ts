/// <reference types="node" />
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';
import { FamiliarService } from './familiar.service';

const ds = AppDataSource as any;
const originalGetRepository = ds.getRepository;
before(() => { ds.getRepository = () => ({}); });
after(() => { ds.getRepository = originalGetRepository; });

function crearServicio(over: Record<string, any> = {}) {
    const creados: any[] = [];
    const repo = {
        existeDni: async () => false,
        crear: async (u: any) => { creados.push(u); return { ...u, id_usuario: 30 }; },
        listarPorTutor: async () => [] as any[],
        ...over,
    };
    const svc = new FamiliarService();
    (svc as any).repo = repo;
    return { svc, creados };
}

const dto = () => ({ dni: '87654321', nombres: '  Lucía ', apellidos: ' Pérez  ', parentesco: 'HIJO', fecha_nacimiento: '2018-03-15' }) as any;

test('registrar rechaza un DNI ya existente', async () => {
    const { svc, creados } = crearServicio({ existeDni: async () => true });
    assert.deepEqual(await svc.registrar(1, dto()), { ok: false, mensaje: 'Ya existe una persona registrada con ese DNI' });
    assert.equal(creados.length, 0);
});

test('registrar crea un FAMILIAR vinculado al tutor con nombres recortados', async () => {
    const { svc, creados } = crearServicio();
    assert.deepEqual(await svc.registrar(1, dto()), { ok: true, mensaje: 'Familiar registrado correctamente', id_familiar: 30 });
    const f = creados[0];
    assert.equal(f.rol, 'FAMILIAR');
    assert.equal(f.id_tutor, 1);
    assert.equal(f.nombres, 'Lucía');
    assert.equal(f.apellidos, 'Pérez');
    assert.equal(f.correo, null);
});

test('listar sin familiares devuelve lista vacía', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.listar(1), { ok: true, familiares: [] });
});

test('listar formatea fecha_nacimiento: Date, string con hora y nula', async () => {
    const { svc } = crearServicio({
        listarPorTutor: async () => [
            { id_usuario: 1, nombres: 'A', apellidos: 'B', dni: '1', fecha_nacimiento: new Date(2018, 2, 5), parentesco: 'HIJO' },
            { id_usuario: 2, nombres: 'C', apellidos: 'D', dni: '2', fecha_nacimiento: '2019-12-31T05:00:00.000Z', parentesco: 'SOBRINO' },
            { id_usuario: 3, nombres: 'E', apellidos: 'F', dni: '3', fecha_nacimiento: null, parentesco: 'OTRO' },
        ],
    });
    const r = await svc.listar(1);
    assert.deepEqual(r.familiares.map(f => f.fecha_nacimiento), ['2018-03-05', '2019-12-31', null]);
    assert.deepEqual(r.familiares[0], { id_familiar: 1, nombres: 'A', apellidos: 'B', dni: '1', fecha_nacimiento: '2018-03-05', parentesco: 'HIJO' });
});
