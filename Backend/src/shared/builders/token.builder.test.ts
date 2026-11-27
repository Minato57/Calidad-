/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

// Secreto SOLO para pruebas (>= 32 bytes, como exige config/security.ts)
process.env.JWT_SECRET = 'test-secret-solo-para-pruebas-unitarias-0123456789';

import { TokenBuilder } from './token.builder';
import { getJwtSecret } from '../../config/security';

test('firma un JWT con id, rol, correo y jti verificable con el secreto', () => {
    const token = new TokenBuilder().conUsuario(7).conRol('PACIENTE').conCorreo('a@b.pe').conSesion('abc').firmar();
    const p = jwt.verify(token, getJwtSecret()) as jwt.JwtPayload;
    assert.equal(p.id, 7);
    assert.equal(p.rol, 'PACIENTE');
    assert.equal(p.correo, 'a@b.pe');
    assert.equal(p.jti, 'abc');
});

test('expiración por defecto de 1 día y configurable', () => {
    const p1 = jwt.decode(new TokenBuilder().conUsuario(1).firmar()) as jwt.JwtPayload;
    assert.equal(p1.exp! - p1.iat!, 24 * 60 * 60);
    const p2 = jwt.decode(new TokenBuilder().conUsuario(1).conExpiracion('15m').firmar()) as jwt.JwtPayload;
    assert.equal(p2.exp! - p2.iat!, 15 * 60);
});

test('un token firmado con otro secreto es rechazado', () => {
    const falso = jwt.sign({ id: 1, rol: 'ADMIN' }, 'otro-secreto-cualquiera-de-32-bytes-xx');
    assert.throws(() => jwt.verify(falso, getJwtSecret()));
});

test('config/security rechaza secretos ausentes o cortos', () => {
    const original = process.env.JWT_SECRET;
    try {
        process.env.JWT_SECRET = '';
        assert.throws(getJwtSecret, /no esta configurado/);
        process.env.JWT_SECRET = 'corto';
        assert.throws(getJwtSecret, /32 bytes/);
    } finally {
        process.env.JWT_SECRET = original;
    }
});
