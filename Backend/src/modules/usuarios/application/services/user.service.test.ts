/// <reference types="node" />
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';

import { AppDataSource } from '../../../../config/datasource';
import { UserService } from './user.service';

const ds = AppDataSource as any;
const originalGetRepository = ds.getRepository;
before(() => { ds.getRepository = () => ({}); });
after(() => { ds.getRepository = originalGetRepository; });

const dto = () => ({
    correo: 'ana@x.pe', contrasena: 'Secreta123', dni: '12345678', nombres: 'Ana', apellidos: 'Pérez',
    telefono: '987654321', genero: 'Femenino', direccion: 'Av. Lima 1', fecha_nacimiento: '1990-05-10',
}) as any;

function crearServicio(over: Record<string, any> = {}) {
    const guardados: any[] = [];
    const repo = {
        findByEmail: async () => null,
        findByDni: async () => null,
        save: async (u: any) => { guardados.push(u); return { ...u, id_usuario: 21 }; },
        ...over,
    };
    const svc = new UserService();
    (svc as any).repo = repo;
    return { svc, guardados };
}

test('register rechaza un correo ya registrado', async () => {
    const { svc, guardados } = crearServicio({ findByEmail: async () => ({ id_usuario: 1 }) });
    assert.deepEqual(await svc.register(dto()), { ok: false, mensaje: 'El correo ya está registrado' });
    assert.equal(guardados.length, 0);
});

test('register rechaza un DNI ya registrado', async () => {
    const { svc, guardados } = crearServicio({ findByDni: async () => ({ id_usuario: 1 }) });
    assert.deepEqual(await svc.register(dto()), { ok: false, mensaje: 'El DNI ya está registrado' });
    assert.equal(guardados.length, 0);
});

test('register crea un PACIENTE con la contraseña hasheada (nunca en texto plano)', async () => {
    const { svc, guardados } = crearServicio();
    const r = await svc.register(dto());
    assert.deepEqual(r, {
        ok: true, mensaje: 'Cuenta creada exitosamente',
        usuario: { id_usuario: 21, correo: 'ana@x.pe', nombres: 'Ana', apellidos: 'Pérez', rol: 'PACIENTE' },
    });
    const u = guardados[0];
    assert.equal(u.rol, 'PACIENTE');
    assert.notEqual(u.contrasena, 'Secreta123');
    assert.equal(await bcrypt.compare('Secreta123', u.contrasena), true);
    assert.equal(u.dni, '12345678');
});
