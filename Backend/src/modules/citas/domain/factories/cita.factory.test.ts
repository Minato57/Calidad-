/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';

import { CitaFactory } from './cita.factory';

const datos = { id_horario: 7, id_especialidad: 2, motivo: 'Control' };

test('crearReserva: estado RESERVADA, sin dependiente y sin id asignado', () => {
    const c = CitaFactory.crearReserva(10, datos);
    assert.equal(c.estado, 'RESERVADA');
    assert.equal(c.id_cita, 0);
    assert.equal(c.id_usuario, 10);
    assert.equal(c.id_horario, 7);
    assert.equal(c.id_dependiente, null);
    assert.equal(c.notas, null);
    assert.ok(c.fecha_registro instanceof Date);
});

test('crearReserva: conserva dependiente y notas cuando se envían', () => {
    const c = CitaFactory.crearReserva(10, { ...datos, id_dependiente: 33, notas: 'alergia' });
    assert.equal(c.id_dependiente, 33);
    assert.equal(c.notas, 'alergia');
});

test('crearCancelada: nace en estado CANCELADA con el motivo indicado', () => {
    const c = CitaFactory.crearCancelada(10, 7, 'Duplicada');
    assert.equal(c.estado, 'CANCELADA');
    assert.equal(c.motivo, 'Duplicada');
    assert.equal(c.id_dependiente, null);
});

test('crearParaDependiente: obliga a indicar el dependiente', () => {
    const c = CitaFactory.crearParaDependiente(10, 44, datos);
    assert.equal(c.id_dependiente, 44);
    assert.equal(c.estado, 'RESERVADA');
    assert.equal(c.notas, null);
});
