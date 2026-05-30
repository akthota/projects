"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TenantContext = exports.prisma = void 0;
exports.getTenantId = getTenantId;
const tenantContext_1 = require("../context/tenantContext");
Object.defineProperty(exports, "TenantContext", { enumerable: true, get: function () { return tenantContext_1.TenantContext; } });
const prisma_1 = __importDefault(require("../prisma"));
exports.prisma = prisma_1.default;
function getTenantId() {
    return tenantContext_1.TenantContext.getTenantId();
}
