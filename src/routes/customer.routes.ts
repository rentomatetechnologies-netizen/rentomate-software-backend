import { Router } from "express";
import { upload } from "../middlewares/upload.middleware";
import { requireCustomer } from "../middlewares/requireCustomer";
import { register, getCustomerByMobile, requestReturn, closeAccount, saveDraft, getDraft, getDraftByMobile, updateBankDetails } from "../controllers/customer.controller";
import { downloadCustomerInvoicePdf } from "../controllers/invoice.controller";
import { submitLocationChange } from "../controllers/locationChange.controller";

const router = Router();

// Every route here reads or changes one person's data, so all of them need
// the OTP token from /verify-otp. requireCustomer runs before multer so an
// unauthenticated request never gets to write files to disk.
router.post("/register", requireCustomer, upload.fields([
  { name: "aadharFrontFile", maxCount: 1 },
  { name: "aadharBackFile", maxCount: 1 },
  { name: "panFrontFile", maxCount: 1 },
  { name: "panBackFile", maxCount: 1 },
  { name: "residenceFile", maxCount: 1 }
]), register);

router.post("/customer/draft", requireCustomer, saveDraft);
router.get("/customer/draft/by-mobile/:mobileNumber", requireCustomer, getDraftByMobile);
router.get("/customer/draft/:draftId", requireCustomer, getDraft);

router.get("/customer/:customerId/invoices/:invoiceId/pdf", requireCustomer, downloadCustomerInvoicePdf);

router.get("/customer/:mobileNumber", requireCustomer, getCustomerByMobile);
router.post("/subscription/return", requireCustomer, requestReturn);
router.post("/account/close", requireCustomer, closeAccount);
router.post("/account/bank-details", requireCustomer, updateBankDetails);
router.post("/customer/location-change", requireCustomer, upload.fields([{ name: "proofDocument", maxCount: 1 }]), submitLocationChange);

export default router;
