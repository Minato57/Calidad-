/// <reference types="node" />
import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { validate } from 'class-validator';

import { esFechaNacimientoValida, IsFechaNacimiento } from './fecha-nacimiento.validator';

test('acepta fechas reales en formato YYYY-MM-DD', () => {
    assert.equal(esFechaNacimientoValida('2000-02-29'), true); // año bisiesto
    assert.equal(esFechaNacimientoValida('1900-01-01'), true); // valor límite inferior
});

test('rechaza formatos inválidos y tipos no string', () => {
    assert.equal(esFechaNacimientoValida('15/01/2000'), false);
    assert.equal(esFechaNacimientoValida('2000-1-5'), false);
    assert.equal(esFechaNacimientoValida(20000115), false);
    assert.equal(esFechaNacimientoValida(null), false);
});

test('rechaza fechas imposibles, anteriores a 1900 o futuras', () => {
    assert.equal(esFechaNacimientoValida('2023-02-29'), false); // no bisiesto
    assert.equal(esFechaNacimientoValida('2024-13-01'), false);
    assert.equal(esFechaNacimientoValida('1899-12-31'), false); // valor límite
    const manana = new Date();
    manana.setDate(manana.getDate() + 1);
    const str = `${manana.getFullYear()}-${String(manana.getMonth() + 1).padStart(2, '0')}-${String(manana.getDate()).padStart(2, '0')}`;
    assert.equal(esFechaNacimientoValida(str), false);
});

class Dto {
    @IsFechaNacimiento()
    fecha!: string;
}

test('decorador @IsFechaNacimiento integra la regla con class-validator', async () => {
    const ok = Object.assign(new Dto(), { fecha: '1995-07-20' });
    const mal = Object.assign(new Dto(), { fecha: '2024-02-31' });
    assert.equal((await validate(ok)).length, 0);
    const errores = await validate(mal);
    assert.equal(errores.length, 1);
    assert.equal(errores[0].constraints?.isFechaNacimiento, 'La fecha de nacimiento no es válida');
});
