/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';

import { UsuarioFactory } from './usuario.factory';

const base = { correo: 'a@b.pe', contrasenaHash: 'hash', dni: '12345678', nombres: 'Ana', apellidos: 'Paz' };

test('crearPaciente: fuerza rol PACIENTE y estado inicial de cuenta limpio', () => {
    const u = UsuarioFactory.crearPaciente({ ...base, telefono: '999', genero: 'Femenino', fecha_nacimiento: '2000-01-15' });
    assert.equal(u.rol, 'PACIENTE');
    assert.equal(u.id_usuario, 0);
    assert.equal(u.inasistencias, 0);
    assert.equal(u.cuenta_bloqueada, false);
    assert.equal(u.intentos_fallidos, 0);
    assert.equal(u.activo, true);
    assert.ok(u.fecha_nacimiento instanceof Date);
    assert.equal(u.direccion, null);
});

test('crearPaciente: sin fecha de nacimiento queda en null', () => {
    const u = UsuarioFactory.crearPaciente({ ...base, telefono: '999', genero: 'Otros', direccion: 'Av. 1' });
    assert.equal(u.fecha_nacimiento, null);
    assert.equal(u.direccion, 'Av. 1');
});

test('crearAdmision / crearAdmin / crearMedico: cada uno fuerza su rol', () => {
    assert.equal(UsuarioFactory.crearAdmision({ ...base, telefono: '1' }).rol, 'ADMISION');
    const admin = UsuarioFactory.crearAdmin(base);
    assert.equal(admin.rol, 'ADMIN');
    assert.equal(admin.telefono, null);
    assert.equal(UsuarioFactory.crearMedico({ ...base, telefono: '1', id_especialidad: 3 }).rol, 'MEDICO');
});

test('crearFamiliar: sin credenciales y emparejado con su tutor', () => {
    const f = UsuarioFactory.crearFamiliar({ idTutor: 5, dni: '87654321', nombres: 'Leo', apellidos: 'Paz', parentesco: 'HIJO', fecha_nacimiento: '2018-05-01' });
    assert.equal(f.rol, 'FAMILIAR');
    assert.equal(f.correo, null);
    assert.equal(f.contrasena, null);
    assert.equal(f.id_tutor, 5);
    assert.equal(f.parentesco, 'HIJO');
    assert.ok(f.fecha_nacimiento instanceof Date);
    assert.equal(UsuarioFactory.crearFamiliar({ idTutor: 5, dni: '1', nombres: 'X', apellidos: 'Y', parentesco: 'HIJA' }).fecha_nacimiento, null);
});
