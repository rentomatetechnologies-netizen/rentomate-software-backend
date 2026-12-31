"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const upload_middleware_1 = require("../middlewares/upload.middleware");
const requireCustomer_1 = require("../middlewares/requireCustomer");
const customer_controller_1 = require("../controllers/customer.controller");
const invoice_controller_1 = require("../controllers/invoice.controller");
const locationChange_controller_1 = require("../controllers/locationChange.controller");
const router = (0, express_1.Router)();
// Every route here reads or changes one person's data, so all of them need
// the OTP token from /verify-otp. requireCustomer runs before multer so an
// unauthenticated request never gets to write files to disk.
router.post("/register", requireCustomer_1.requireCustomer, upload_middleware_1.upload.fields([
    { name: "aadharFrontFile", maxCount: 1 },
    { name: "aadharBackFile", maxCount: 1 },
    { name: "panFrontFile", maxCount: 1 },
    { name: "panBackFile", maxCount: 1 },
    { name: "residenceFile", maxCount: 1 }
]), customer_controller_1.register);
router.post("/customer/draft", requireCustomer_1.requireCustomer, customer_controller_1.saveDraft);
router.get("/customer/draft/by-mobile/:mobileNumber", requireCustomer_1.requireCustomer, customer_controller_1.getDraftByMobile);
router.get("/customer/draft/:draftId", requireCustomer_1.requireCustomer, customer_controller_1.getDraft);
router.get("/customer/:customerId/invoices/:invoiceId/pdf", requireCustomer_1.requireCustomer, invoice_controller_1.downloadCustomerInvoicePdf);
router.get("/customer/:mobileNumber", requireCustomer_1.requireCustomer, customer_controller_1.getCustomerByMobile);
router.post("/subscription/return", requireCustomer_1.requireCustomer, customer_controller_1.requestReturn);
router.post("/account/close", requireCustomer_1.requireCustomer, customer_controller_1.closeAccount);
router.post("/account/bank-details", requireCustomer_1.requireCustomer, customer_controller_1.updateBankDetails);
router.post("/customer/location-change", requireCustomer_1.requireCustomer, upload_middleware_1.upload.fields([{ name: "proofDocument", maxCount: 1 }]), locationChange_controller_1.submitLocationChange);
exports.default = router;
//# sourceMappingURL=customer.routes.js.map