import { ApplicationError, StatusCode } from '@civkit/core/errors';
import { mixin } from '@civkit/core/lang';
import { assignTransferProtocolMeta, extractTransferProtocolMeta, RPC_MARSHAL } from './meta';

export { ApplicationError, StatusCode, RPC_TRANSFER_PROTOCOL_META_SYMBOL } from '@civkit/core/errors';

export enum APPLICATION_ERROR {
    UNKNOWN_ERROR = -1,

    PARAM_VALIDATION_ERROR = 40001,

    SQL_CREATION_ERROR = 40002,
    DATA_STREAM_BROKEN_ERROR = 40003,
    UNEXPECTED_MIME_TYPE_ERROR = 40004,

    SSO_LOGIN_REQUIRED = 40101,
    AUTHENTICATION_FAILED = 40102,
    AUTHENTICATION_REQUIRED = 40103,

    OPERATION_NOT_ALLOWED = 40301,
    SSO_SUPER_USER_REQUIRED = 40302,
    SECURITY_INSPECTION_REQUIRED = 40303,
    ACCOUNT_SUSPENDED = 40304,

    INTERNAL_RESOURCE_NOT_FOUND = 40401,
    RPC_METHOD_NOT_FOUND = 40402,
    REQUESTED_ENTITY_NOT_FOUND = 40403,

    INTERNAL_RESOURCE_METHOD_NOT_ALLOWED = 40501,
    INCOMPATIBLE_METHOD_ERROR = 40502,

    TIMEOUT_EXPECTING_EVENT = 40801,
    TIMEOUT_EXPECTING_TASK_COMPLETE = 40802,

    INTERNAL_RESOURCE_ID_CONFLICT = 40901,
    RESOURCE_POLICY_DENY = 40902,

    REQUEST_PAYLOAD_TOO_LARGE = 41301,

    INTERNAL_DATA_CORRUPTION = 42201,
    IDENTIFIER_NAMESPACE_OCCUPIED = 42202,
    SUBMITTED_DATA_MALFORMED = 42203,
    EXTERNAL_SERVICE_FAILURE = 42204,
    DOWNSTREAM_SERVICE_FAILURE = 42205,
    ASSERTION_FAILURE = 42206,

    TOO_MANY_REQUESTS = 42901,
    TOO_MANY_TRIES = 42902,

    SERVER_INTERNAL_ERROR = 50001,
    DOWNSTREAM_SERVICE_ERROR = 50002,
    SERVER_SUBPROCESS_ERROR = 50003,
    SANDBOX_BUILD_NOT_FOUND = 50004,
    NOT_IMPLEMENTED_ERROR = 50005,
    RESPONSE_STREAM_CLOSED = 50006,

    NO_APPROPRIATE_X509_CERTIFICATE_ERROR = 50102,
}

declare module '@civkit/core/errors' {
    interface ApplicationError {
        /** Added by `@civkit/rpc`: the error as a response body, `data: null`, carrying its transfer-protocol metadata. */
        [RPC_MARSHAL](): any;
    }
}

mixin(ApplicationError.prototype, {
    [RPC_MARSHAL](this: ApplicationError) {
        return assignTransferProtocolMeta(
            {
                data: null,
                ...this.toObject()
            },
            extractTransferProtocolMeta(this)
        );
    }
});

@StatusCode(APPLICATION_ERROR.PARAM_VALIDATION_ERROR)
export class ParamValidationError extends ApplicationError {
    constructor(detail?: any) {
        super(detail);
        if (detail?.readableMessage) {
            this.readableMessage = `${this.name}(${this.path}): ${detail.readableMessage}`;
        } else {
            this.readableMessage = `${this.name}(${this.path}): ${this.message}`;
        }
    }
}

@StatusCode(APPLICATION_ERROR.AUTHENTICATION_FAILED)
export class AuthenticationFailedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.AUTHENTICATION_REQUIRED)
export class AuthenticationRequiredError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.INTERNAL_RESOURCE_NOT_FOUND)
export class ResourceNotFoundError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.RPC_METHOD_NOT_FOUND)
export class RPCMethodNotFoundError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.REQUESTED_ENTITY_NOT_FOUND)
export class RequestedEntityNotFoundError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.INTERNAL_RESOURCE_METHOD_NOT_ALLOWED)
export class ResourceMethodNotAllowedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.INCOMPATIBLE_METHOD_ERROR)
export class IncompatibleMethodError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.TIMEOUT_EXPECTING_EVENT)
export class TimeoutExpectingEventError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.TIMEOUT_EXPECTING_TASK_COMPLETE)
export class TimeoutExpectingTaskCompleteError extends ApplicationError { }


@StatusCode(APPLICATION_ERROR.OPERATION_NOT_ALLOWED)
export class OperationNotAllowedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.SECURITY_INSPECTION_REQUIRED)
export class SecurityInspectionRequiredError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.ACCOUNT_SUSPENDED)
export class AccountSuspendedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.ASSERTION_FAILURE)
export class AssertionFailureError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.TOO_MANY_REQUESTS)
export class TooManyRequestsError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.TOO_MANY_TRIES)
export class TooManyTriesError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.INTERNAL_RESOURCE_ID_CONFLICT)
export class ResourceIdConflictError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.RESOURCE_POLICY_DENY)
export class ResourcePolicyDenyError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.INTERNAL_DATA_CORRUPTION)
export class DataCorruptionError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.DATA_STREAM_BROKEN_ERROR)
export class DataStreamBrokenError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.UNEXPECTED_MIME_TYPE_ERROR)
export class UnexpectedMimeTypeError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.DOWNSTREAM_SERVICE_ERROR)
export class DownstreamServiceError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.SERVER_SUBPROCESS_ERROR)
export class ServerSubprocessError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.SERVER_INTERNAL_ERROR)
export class InternalServerError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.NOT_IMPLEMENTED_ERROR)
export class NotImplementedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.NO_APPROPRIATE_X509_CERTIFICATE_ERROR)
export class NoAppropriateX509CertificateError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.IDENTIFIER_NAMESPACE_OCCUPIED)
export class IdentifierNamespaceOccupiedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.EXTERNAL_SERVICE_FAILURE)
export class ExternalServiceFailureError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.DOWNSTREAM_SERVICE_FAILURE)
export class DownstreamServiceFailureError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.SUBMITTED_DATA_MALFORMED)
export class SubmittedDataMalformedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.REQUEST_PAYLOAD_TOO_LARGE)
export class RequestPayloadTooLargeError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.SANDBOX_BUILD_NOT_FOUND)
export class SandboxBuildNotFoundError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.RESPONSE_STREAM_CLOSED)
export class ResponseStreamClosedError extends ApplicationError { }

@StatusCode(APPLICATION_ERROR.SSO_SUPER_USER_REQUIRED)
export class SSOSuperUserRequiredError extends ApplicationError { }
